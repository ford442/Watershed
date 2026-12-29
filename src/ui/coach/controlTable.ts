/**
 * controlTable.ts — what each control is pressed with, on each device: the one
 * source for the coach's prompts and the controls page.
 *
 * Rebindable actions are read from the same tables the InputHub's sources read
 * (`bindings`, `padBindings`), so a rebind changes the prompt. The rest (mouse
 * look, the paddle keys and triggers, pause, the on-screen buttons) are fixed
 * by those sources and listed here.
 */
import './coachStrings';
import { bindingLabel } from '../settingsPanel/bindingLabel';
import type { TFunction } from '../../i18n/i18n';
import type { Binding, Bindings } from '../../systems/settings/settingsDerive';

export type PromptDevice = 'keyboard' | 'gamepad' | 'touch';
export const PROMPT_DEVICES: readonly PromptDevice[] = ['keyboard', 'gamepad', 'touch'];

export type ControlId =
  | 'look'
  | 'move'
  | 'steer'
  | 'jump'
  | 'sprint'
  | 'brake'
  | 'dodge'
  | 'bail'
  | 'paddleLeft'
  | 'paddleRight'
  | 'edge'
  | 'stroke'
  | 'roll'
  | 'climb'
  | 'portage'
  | 'pause'
  | 'fullscreen';

export interface DeviceBindings {
  readonly keys: Bindings;
  readonly pad: Bindings;
}

const key = (code: string): Binding => ({ kind: 'key', code });
const padButton = (n: number): Binding => ({ kind: 'gamepad-button', code: `Button${n}` });

/** The keys fixed by KeyboardMouseSource and the shell (not in the rebind table). */
const PADDLE_KEYS = { left: key('KeyQ'), right: key('KeyE') };
export const FULLSCREEN_KEY = 'KeyF';

function keyboardKeys(control: ControlId, b: Bindings, t: TFunction): string[] {
  const name = (...list: Binding[]) => list.map((binding) => bindingLabel(binding, t));
  switch (control) {
    case 'look':
      return [t('bind.mouse')];
    case 'move':
      return name(b.forward, b.leftward, b.backward, b.rightward);
    case 'steer':
    case 'edge':
      return name(b.leftward, b.rightward);
    case 'jump':
    case 'roll':
    case 'climb':
    case 'portage':
      return name(b.jump);
    case 'sprint':
      return name(b.sprint);
    case 'brake':
      return name(b.brake);
    case 'dodge':
    case 'bail':
      return name(b.dodge);
    case 'paddleLeft':
      return name(PADDLE_KEYS.left);
    case 'paddleRight':
      return name(PADDLE_KEYS.right);
    case 'stroke':
      return name(b.stroke, PADDLE_KEYS.left, PADDLE_KEYS.right);
    case 'pause':
      return [t('bind.esc')];
    case 'fullscreen':
      return name(key(FULLSCREEN_KEY));
  }
}

function gamepadKeys(control: ControlId, b: Bindings, t: TFunction): string[] {
  const name = (...list: Binding[]) => list.map((binding) => bindingLabel(binding, t));
  switch (control) {
    case 'look':
      return [t('bind.rightStick')];
    case 'move':
      return name(b.forward, b.leftward, b.backward, b.rightward);
    case 'steer':
    case 'edge':
      return name(b.leftward, b.rightward);
    case 'jump':
    case 'roll':
    case 'climb':
    case 'portage':
      return name(b.jump);
    case 'sprint':
      return name(b.sprint);
    case 'brake':
      return name(b.brake);
    case 'dodge':
    case 'bail':
      return name(b.dodge);
    case 'paddleLeft':
      return name(padButton(6));
    case 'paddleRight':
      return name(padButton(7));
    case 'stroke':
      return name(b.stroke, padButton(6), padButton(7));
    case 'pause':
      return name(padButton(9));
    case 'fullscreen':
      return [];
  }
}

/** The on-screen controls (components/TouchControls.tsx). No touch button sprints, brakes or dodges. */
function touchKeys(control: ControlId, t: TFunction): string[] {
  switch (control) {
    case 'look':
      return [t('bind.touchLook')];
    case 'move':
    case 'steer':
    case 'edge':
      return [t('bind.touchStick')];
    case 'jump':
    case 'roll':
    case 'climb':
    case 'portage':
      return [t('bind.touchJump')];
    case 'bail':
      return [t('bind.touchBail')];
    case 'paddleLeft':
      return [t('bind.touchPaddleLeft')];
    case 'paddleRight':
      return [t('bind.touchPaddleRight')];
    case 'stroke':
      return [t('bind.touchPaddleLeft'), t('bind.touchPaddleRight')];
    case 'pause':
      return [t('bind.touchPause')];
    case 'sprint':
    case 'brake':
    case 'dodge':
    case 'fullscreen':
      return [];
  }
}

/** The labels of what presses `control` on `device`; empty when that device cannot. */
export function controlKeys(control: ControlId, device: PromptDevice, bindings: DeviceBindings, t: TFunction): string[] {
  if (device === 'touch') return touchKeys(control, t);
  return device === 'gamepad' ? gamepadKeys(control, bindings.pad, t) : keyboardKeys(control, bindings.keys, t);
}
