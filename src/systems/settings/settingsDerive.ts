/**
 * settingsDerive.ts — Pure helpers for the settings system.
 *
 * These functions are deliberately free of React, Zustand, and DOM state so
 * they can be unit-tested without a GL context (see settingsDerive.test.ts).
 *
 * Responsibilities:
 * - Canonical action list + default bindings.
 * - `bindingsToDreiMap` — derive the <KeyboardControls map> array from bindings.
 * - `qualityToEffects` — map a quality preset to which post effects are present.
 * - Conflict detection + reserved-input rules for rebinding.
 */

import type { MessageKey } from '../../i18n/i18n';
import type { QualityPreset } from '../session/sessionStore';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** `river`: the river voice (systems/audio/riverVoice), its own channel beside the SFX. */
export type VolumeChannel = 'master' | 'music' | 'sfx' | 'river';

/** Quality preset owned by the settings panel. Kept separate from the renderer's
 *  QualityLevel ('low'|'medium'|'high'|'ultra') and mapped via settingsQualityToLOD. */
export type SettingsQuality = 'low' | 'med' | 'high';

/**
 * A binding is NOT "a key" — right-click-forward is a mouse button. Always use
 * the physical `event.code` for keys (never `event.key`, which scrambles under
 * AZERTY/Dvorak), and a synthetic Mouse<button> code for mouse buttons.
 */
export type BindingKind = 'key' | 'mouse' | 'gamepad-button' | 'gamepad-axis';
export interface Binding {
  kind: BindingKind;
  /**
   * `event.code` for keys (e.g. 'KeyW'); 'Mouse0'|'Mouse1'|'Mouse2' for mouse
   * buttons; `Button<n>` for a standard-mapping gamepad button (0 = A … 15 =
   * d-pad right); `Axis<n><+|->` for one direction of a gamepad axis
   * (`Axis1-` = left stick up).
   */
  code: string;
}

/** True for the two device kinds that live in the gamepad binding table. */
export function isGamepadBinding(binding: Binding): boolean {
  return binding.kind === 'gamepad-button' || binding.kind === 'gamepad-axis';
}

/** Rebindable actions — a subset that mirrors the drei KeyboardControls map. */
export type SettingsAction =
  | 'forward'
  | 'backward'
  | 'leftward'
  | 'rightward'
  | 'jump'
  | 'sprint'
  | 'brake'
  | 'dodge'
  | 'stroke';

export const SETTINGS_ACTIONS: SettingsAction[] = [
  'forward',
  'backward',
  'leftward',
  'rightward',
  'jump',
  'sprint',
  'brake',
  'dodge',
  'stroke',
];

/** Each action's name as a catalog key (#566); the Options panel translates it. */
export const ACTION_LABELS = {
  forward: 'settings.action.forward',
  backward: 'settings.action.backward',
  leftward: 'settings.action.leftward',
  rightward: 'settings.action.rightward',
  jump: 'settings.action.jump',
  sprint: 'settings.action.sprint',
  brake: 'settings.action.brake',
  dodge: 'settings.action.dodge',
  stroke: 'settings.action.stroke',
} as const satisfies Record<SettingsAction, MessageKey>;

export type Bindings = Record<SettingsAction, Binding>;

// ---------------------------------------------------------------------------
// Defaults — mirror the historical hardcoded map in Experience.tsx.
// ---------------------------------------------------------------------------

export const DEFAULT_BINDINGS: Bindings = {
  forward: { kind: 'key', code: 'KeyW' },
  backward: { kind: 'key', code: 'KeyS' },
  leftward: { kind: 'key', code: 'KeyA' },
  rightward: { kind: 'key', code: 'KeyD' },
  jump: { kind: 'key', code: 'Space' },
  sprint: { kind: 'key', code: 'ShiftLeft' },
  brake: { kind: 'key', code: 'ControlLeft' },
  dodge: { kind: 'key', code: 'AltLeft' },
  // A swim stroke (#624 A). The raft paddles (Q / E) stroke too.
  stroke: { kind: 'key', code: 'KeyV' },
};

/**
 * Standard-mapping gamepad defaults (#486 B). Sticks are the movement axes
 * (axis 1 is up = −1), A jumps, X dodges, the bumpers sprint and brake. The
 * triggers are the raft paddles and Start is PAUSE; neither is rebindable.
 * The d-pad answers for the four directions unless the player claims it.
 */
export const DEFAULT_PAD_BINDINGS: Bindings = {
  forward: { kind: 'gamepad-axis', code: 'Axis1-' },
  backward: { kind: 'gamepad-axis', code: 'Axis1+' },
  leftward: { kind: 'gamepad-axis', code: 'Axis0-' },
  rightward: { kind: 'gamepad-axis', code: 'Axis0+' },
  jump: { kind: 'gamepad-button', code: 'Button0' },
  sprint: { kind: 'gamepad-button', code: 'Button5' },
  brake: { kind: 'gamepad-button', code: 'Button4' },
  dodge: { kind: 'gamepad-button', code: 'Button2' },
  // B strokes (#624 A); the triggers (the raft paddles) stroke too.
  stroke: { kind: 'gamepad-button', code: 'Button1' },
};

/** Standard-mapping buttons the game owns; never capturable as a rebind. */
export const RESERVED_PAD_BUTTONS: ReadonlySet<number> = new Set([6, 7, 8, 9]);

/** Fixed d-pad alternates for the movement actions (standard mapping 12–15). */
export const DPAD_ALTERNATES: Partial<Record<SettingsAction, number>> = {
  forward: 12,
  backward: 13,
  leftward: 14,
  rightward: 15,
};

// ---------------------------------------------------------------------------
// Reserved inputs — can never be captured.
// ---------------------------------------------------------------------------

/**
 * Physical codes the browser owns or that the menu system needs. Capturing
 * these would either be swallowed by the browser or break menu/pointer-lock
 * handling.
 */
export const RESERVED_CODES: ReadonlySet<string> = new Set([
  'Escape',
  'Tab',
  'F5',
  'F11',
  'F12',
  'ContextMenu',
  'MetaLeft',
  'MetaRight',
]);

/**
 * True when a keyboard capture event must be rejected: a reserved code, or a
 * browser-owned modifier combo (Ctrl+W, Cmd+…) that we can't reliably intercept.
 */
export function isReservedKeyCapture(e: {
  code: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
}): boolean {
  if (RESERVED_CODES.has(e.code)) return true;
  // Modifier keys pressed alone are fine as bindings (Shift/Ctrl/Alt sprint etc.),
  // but Ctrl/Cmd + another key is a browser-owned combo.
  const isModifierItself =
    e.code.startsWith('Control') ||
    e.code.startsWith('Shift') ||
    e.code.startsWith('Alt') ||
    e.code.startsWith('Meta');
  if ((e.ctrlKey || e.metaKey) && !isModifierItself) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Conflict detection
// ---------------------------------------------------------------------------

export function bindingsEqual(a: Binding, b: Binding): boolean {
  return a.kind === b.kind && a.code === b.code;
}

/**
 * Returns the action already bound to `binding` (other than `exclude`), or null.
 * Used by bindAction to reject/swap a double-bound physical input.
 */
export function findConflict(
  bindings: Bindings,
  binding: Binding,
  exclude?: SettingsAction
): SettingsAction | null {
  for (const action of SETTINGS_ACTIONS) {
    if (action === exclude) continue;
    if (bindingsEqual(bindings[action], binding)) return action;
  }
  return null;
}

// ---------------------------------------------------------------------------
// drei <KeyboardControls> map derivation
// ---------------------------------------------------------------------------

/** Implicit arrow-key alternates for the four movement actions (not rebindable). */
const ARROW_ALTERNATES: Partial<Record<SettingsAction, string>> = {
  forward: 'ArrowUp',
  backward: 'ArrowDown',
  leftward: 'ArrowLeft',
  rightward: 'ArrowRight',
};

export interface DreiKeyMapEntry {
  name: string;
  keys: string[];
}

/**
 * Derive the drei KeyboardControls `map` from bindings. Movement actions also
 * answer to the arrow keys (`ARROW_ALTERNATES`). Only key-kind bindings
 * are included — mouse bindings are handled separately by KeyboardMouseSource,
 * since drei's KeyboardControls only listens to the keyboard.
 *
 * Pure: changing the returned reference rebuilds drei's listeners with no custom
 * event system.
 */
export function bindingsToDreiMap(bindings: Bindings): DreiKeyMapEntry[] {
  const claimed = new Set<string>();
  for (const action of SETTINGS_ACTIONS) {
    const b = bindings[action];
    if (b.kind === 'key') claimed.add(b.code);
  }

  const map: DreiKeyMapEntry[] = [];
  for (const action of SETTINGS_ACTIONS) {
    const b = bindings[action];
    if (b.kind === 'key') {
      const alt = ARROW_ALTERNATES[action];
      // Arrows are a fixed second key for movement, unless the player has bound
      // that arrow to something else.
      const keys = alt && !claimed.has(alt) ? [b.code, alt] : [b.code];
      map.push({ name: action, keys });
    }
  }
  return map;
}

/** Mouse-bound actions, as `{ action: 'Mouse2' }`. Consumed by KeyboardMouseSource. */
export function bindingsToMouseMap(
  bindings: Bindings
): Partial<Record<SettingsAction, string>> {
  const out: Partial<Record<SettingsAction, string>> = {};
  for (const action of SETTINGS_ACTIONS) {
    const b = bindings[action];
    if (b.kind === 'mouse') out[action] = b.code;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Quality → post-effect presence (pure, tested)
// ---------------------------------------------------------------------------

export interface EffectPresence {
  bloom: boolean;
  vignette: boolean;
  chromaticAberration: boolean;
  godRays: boolean;
  ssao: boolean;
  /** Temporal AA and upscaling, where the page allows history (`temporalAaAllowed`). */
  temporalAA: boolean;
}

/**
 * Which post-processing effects are present for a quality preset. Effect
 * *toggles* apply live; resolution/multisampling changes are deferred to reload.
 */
export function qualityToEffects(quality: SettingsQuality): EffectPresence {
  switch (quality) {
    case 'low':
      return {
        bloom: true,
        vignette: true,
        chromaticAberration: false,
        godRays: false,
        ssao: false,
        temporalAA: false,
      };
    case 'med':
      return {
        bloom: true,
        vignette: true,
        chromaticAberration: true,
        godRays: true,
        ssao: false,
        temporalAA: false,
      };
    case 'high':
    default:
      return {
        bloom: true,
        vignette: true,
        chromaticAberration: true,
        godRays: true,
        ssao: true,
        temporalAA: true,
      };
  }
}

/**
 * Effect presence for the renderer's *effective* quality — the adaptive LOD's,
 * which can sit below the settings preset under load. Ultra runs High's set.
 */
export function effectsForLODQuality(quality: QualityPreset): EffectPresence {
  switch (quality) {
    case 'low':
      return qualityToEffects('low');
    case 'medium':
      return qualityToEffects('med');
    default:
      return qualityToEffects('high');
  }
}

/** Map the settings-panel quality onto the renderer's LOD QualityPreset. */
export function settingsQualityToLOD(quality: SettingsQuality): QualityPreset {
  switch (quality) {
    case 'low':
      return 'low';
    case 'med':
      return 'medium';
    case 'high':
    default:
      return 'high';
  }
}

/** The quality buttons' labels as catalog keys (#566). */
export const QUALITY_LABELS = {
  low: 'settings.quality.low',
  med: 'settings.quality.med',
  high: 'settings.quality.high',
} as const satisfies Record<SettingsQuality, MessageKey>;
