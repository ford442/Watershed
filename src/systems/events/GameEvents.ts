/**
 * GameEvents.ts — the game's one event bus, typed (#503 C).
 *
 * Replaces ad-hoc `window.dispatchEvent(new CustomEvent('…'))`: 20 event names,
 * `as CustomEvent` casts at every listener, no map of who sends what, and 8+
 * events nobody listened to. Every event here has a `GameEventMap` entry and
 * at least one `gameEvents.on` call site (`GameEvents.test.ts` checks both
 * against the source), and nothing else in `src/` may dispatch on `window`
 * (ESLint `no-restricted-syntax`).
 *
 * Private listener lists, not `window`: listeners cannot collide with DOM
 * events, the bus runs in Node (the headless campaign, #556), and tests reset
 * it with `gameEvents.clear()`.
 */
import type { SurfaceMaterial } from '../vehicle/VehicleSystem';
import type { HazardKind, HazardPhase } from '../hazards/hazardTypes';
import type { VehicleMode } from '../vehicle/vehicleModeTypes';
import type { AirTier, LaunchLabelKey } from '../score/scoreLaunch';
import { defineRunState } from '../../sim/core/runScope';
import type { VehicleKind } from '../../vehicles/vehicleKind';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface CameraShakeDetail {
  intensity: number;
  /** Seconds. */
  duration: number;
  frequency?: number;
  /** Peak roll (radians). */
  angular?: number;
}

export interface SegmentEnterDetail {
  segmentIndex: number;
  flowSpeed: number;
  gravityMultiplier?: number | undefined;
  slipperiness: number;
  segmentState: string;
  surviveBonus: number;
  washedOutGap: boolean;
  forceVehicle: VehicleKind | null;
}

export interface WaterFlowDetail {
  flowSpeed: number;
  turbulence: number;
  state: string;
  point?: [number, number, number];
}

export interface RunResetDetail {
  biome?: string;
  flowSpeed?: number;
  segmentIndex?: number;
}

export interface PillarBreakDetail {
  /** Authored segment index where the pillar lived. */
  segmentIndex: number;
  /** Stable pillar id within the segment (instance index). */
  pillarIndex: number;
  /** World-space impact point. */
  impactPoint: Vec3Like;
  /** Player speed at impact (m/s). */
  impactSpeed: number;
  /** Number of physics fragments spawned (0 if pool was full). */
  fragmentCount: number;
}

export interface TrestleBreakDetail {
  /** Authored segment index the trestle spans. */
  segmentIndex: number;
  /** Stable plank index within the span (see TrestleSpan.planks). */
  plankIndex: number;
  /** World-space impact point. */
  impactPoint: Vec3Like;
  /** Player speed at impact (m/s). */
  impactSpeed: number;
  /** Deck washout at the run's launch hour, 0–1. */
  washout: number;
}

/** A hazard entered a lifecycle phase (#522; hazardTypes.ts). Telegraph cues listen for it. */
export interface HazardPhaseDetail {
  hazardId: string;
  kind: HazardKind;
  segmentIndex: number;
  phase: HazardPhase;
  /** Anchor in world space as the step saw it (null when its segment was not live). */
  anchor: Vec3Like | null;
  /** On `telegraph`: seconds until it turns active (the caption's countdown, #558 C.3). */
  warnSeconds?: number;
}

/**
 * A caption for a gameplay-relevant sound (#558 C.3). `id` is the catalog key's
 * tail (`caption.<id>`); the layer words it. Direction is where the sound is
 * relative to the player's view: −1 left, 0 ahead / unknown, 1 right.
 */
export interface CaptionDetail {
  id: string;
  direction: -1 | 0 | 1;
  /** Higher wins when the layer is full (hazards 3, impacts 2, splashes 1). */
  priority: number;
  /** Interpolated into the message (`{seconds}`). */
  seconds?: number;
}

/** An active hazard reached the player and its consequence was applied (#522). */
export interface HazardHitDetail {
  hazardId: string;
  kind: HazardKind;
  segmentIndex: number;
  wetness: number;
  chill: number;
}

/** A vehicle-mode transition (#624 A): capsized, in the water, climbing, back aboard, on a portage. */
export interface VehicleModeDetail {
  from: VehicleMode;
  to: VehicleMode;
  /** Why (vehicleMode.ts `VehicleModeCause`): roll, hazard, flipped, climb, climbed, let-go, portage, carried. */
  cause: string;
  segmentIndex: number;
}

export interface ShelfLaunchDetail {
  bodyHandle: number;
  launchPos: Vec3Like;
  downstreamSpeed: number;
}

/**
 * Vehicle cues (#556 A). The physics steps report what happened — a jump, a
 * landing, a footstep, an impact — and never call audio, the camera or a
 * particle pool themselves, so the step runs with no listener at all (the
 * headless campaign). The vehicle's R3F host subscribes (`runnerCues.ts`,
 * `raftCues.ts`). A cue's detail is valid only during the emit: hot cues
 * (footsteps) reuse one payload object, so a listener copies what it keeps.
 */

export interface VehicleJumpDetail {
  /** Horizontal speed at take-off (m/s): the jump sound's pitch. */
  speed: number;
  /** The air jump (the second jump), not a take-off. */
  double: boolean;
}

export interface VehicleFootstepDetail {
  material: 'moss' | 'rock';
  /** Running in the shallows. */
  wet: boolean;
}

export interface VehicleShakeDetail {
  vehicle: VehicleKind;
  intensity: number;
  /** Seconds; the shake's default when omitted. */
  duration?: number;
}

/** A hard hit: the vehicle's collision burst at `point` (copy it). */
export interface VehicleImpactDetail {
  vehicle: VehicleKind;
  material: SurfaceMaterial;
  point: Vec3Like;
  /** Burst strength, 0–1. */
  intensity: number;
}

/** A shelf launch's valid landing (LaunchScoringSession): the reward before combo / multiplier. */
export interface LaunchScoredDetail {
  tier: AirTier;
  score: number;
  comboDelta: number;
  clean: boolean;
  airTimeSec: number;
}

/** Event name → payload. `void` events carry no detail. */
export interface GameEventMap {
  'biome-change': { biome: string; segmentIndex?: number };
  'boost-triggered': { intensity: number; duration: number };
  /** Continuous low rumble level (0 = off); replaces, does not stack. */
  'camera-rumble': { intensity: number };
  'camera-shake': CameraShakeDetail;
  /** A gameplay sound, as text (captions; off unless the player turns them on). */
  caption: CaptionDetail;
  /** A vehicle or a breaking prop hit a surface hard enough to be heard. */
  'collision-sound': { material: SurfaceMaterial; force: number; point: Vec3Like };
  /** The expedition's view changed (systems/expedition/expeditionRun): a fork drawn or taken, a cache, a wipeout, the end. */
  'expedition-view': void;
  'hazard-hit': HazardHitDetail;
  'hazard-phase': HazardPhaseDetail;
  /**
   * The lesson view changed (systems/lessons/lessonRun): a beat came up, was retried or bailed, or
   * the last one passed. The HUD follows this, not frames: a stepped page may draw few of them.
   */
  'lesson-view': void;
  /** A taught beat was passed (systems/lessons); `skipped`: the rewind limit passed it. */
  'lesson-done': { id: string; skipped: boolean };
  /** The player left a beat's segment without it: the host puts them back at its start. */
  'lesson-rewind': { segmentIndex: number };
  /** Every beat is passed: the host finishes the run. */
  'lessons-finished': { total: number; skipped: number };
  'player-near-miss': { speed: number };
  'segment-enter': SegmentEnterDetail;
  'segment-spawn': { segmentIndex: number; spawnPoint: Vec3Like };
  'segment-spawns': { points: Record<number, Vec3Like> };
  'water-flow-update': WaterFlowDetail;
  'watershed-run-reset': RunResetDetail;
  pillarBreak: PillarBreakDetail;
  trestleBreak: TrestleBreakDetail;
  shelfLaunch: ShelfLaunchDetail;
  /** A launch session opened; `label` is the predicted tier (the HUD popup). */
  /** `labelKey`: the predicted tier's catalog key (the HUD translates, #566). */
  'launch-started': { labelKey: LaunchLabelKey };
  'launch-scored': LaunchScoredDetail;
  'vehicle-jump': VehicleJumpDetail;
  /** Touch-down after air time; `impactSpeed` is |v.y| (m/s). */
  'vehicle-land': { impactSpeed: number };
  'vehicle-footstep': VehicleFootstepDetail;
  'vehicle-dodge': void;
  /** A one-shot camera shake the vehicle asked for (the host adds the haptic pulse). */
  'vehicle-shake': VehicleShakeDetail;
  'vehicle-impact': VehicleImpactDetail;
  /**
   * The vehicle tuner's surge (#577 A.2): `boost` on a jump press off cooldown,
   * `wall` when riding a wall at speed. The host plays its sound.
   */
  'vehicle-surge': { kind: 'boost' | 'wall' };
  /** The vehicle came inside an authored whirlpool's reach (vortexSimSystem.ts). The host plays its roar. */
  'vortex-enter': { strength: number };
  /** The run's portage / cache state was replaced (journey/runSession.ts `getPortageCacheState`). */
  'portage-cache': void;
  /**
   * A body and the water (splashSimSystem.ts): went in, came out, or left a patch of foam behind
   * it. The field is already disturbed; the host draws the splash.
   */
  'water-contact': { kind: 'entry' | 'exit' | 'foam'; x: number; z: number };
  'raft-paddle': { side: 'left' | 'right' };
  'raft-splash': { intensity: number };
  'raft-tip': void;
  /** A kayak blade entering the water (#659 D): which side, how hard, where. */
  'kayak-stroke': { side: 'left' | 'right'; power: number; reverse: boolean; point: Vec3Like };
  /** The kayak's hull meeting the water from a drop. */
  'kayak-slap': { intensity: number };
  /** Caught an eddy, or peeled out of one back into the current. */
  'kayak-eddy': { phase: 'catch' | 'peel'; speed: number };
  /** The hip-snap roll: the window opening, made, or missed. */
  'kayak-roll': { phase: 'window' | 'rolled' | 'missed' };
  /** The hull is going over (#624 A): the capsize cue — glyph, word, caption and sound. */
  'raft-capsize-cue': { segmentIndex: number };
  /** The player changed vehicle mode (#624 A; vehicles/vehicleMode.ts). */
  'vehicle-mode': VehicleModeDetail;
  /** An authored portage is on offer ahead (#624 A): accept with Jump; `seconds` is its known cost. */
  'portage-offer': { segmentIndex: number; seconds: number };
}

export type GameEventName = keyof GameEventMap;

type Handler<K extends GameEventName> = (detail: GameEventMap[K]) => void;
type AnyHandler = (detail: never) => void;

const NO_HANDLERS: readonly AnyHandler[] = [];

/** A listener threw: report it like an EventTarget would and keep delivering. */
function reportListenerError(err: unknown): void {
  if (typeof globalThis.reportError === 'function') globalThis.reportError(err);
  else console.error('[gameEvents] listener threw', err);
}

export class GameEventBus {
  /**
   * Listeners per event, copy-on-write: `on` / `off` replace the array, so an
   * emit walks a snapshot without copying it and allocates nothing of its own
   * (the vehicle step emits footsteps every few steps, #556 A). Delivery order
   * is subscription order, as it was on the EventTarget this replaced.
   */
  private handlers = new Map<GameEventName, readonly AnyHandler[]>();

  /** Deliver `detail` to every current listener of `type`, synchronously. */
  emit<K extends GameEventName>(type: K, detail: GameEventMap[K]): void {
    const list = (this.handlers.get(type) ?? NO_HANDLERS) as readonly Handler<K>[];
    for (let i = 0; i < list.length; i += 1) {
      try {
        list[i]!(detail);
      } catch (err) {
        reportListenerError(err);
      }
    }
  }

  /** Listen to `type`; returns the unsubscribe (an effect cleanup as-is). */
  on<K extends GameEventName>(type: K, handler: Handler<K>): () => void {
    // A wrapper per subscription: subscribing one function twice is two listeners, and off() drops its own.
    const listener: Handler<K> = (detail) => handler(detail);
    this.handlers.set(type, [...(this.handlers.get(type) ?? NO_HANDLERS), listener as AnyHandler]);
    return () => {
      const list = this.handlers.get(type);
      if (!list) return;
      const at = list.indexOf(listener as AnyHandler);
      if (at < 0) return;
      const next = list.slice();
      next.splice(at, 1);
      if (next.length > 0) this.handlers.set(type, next);
      else this.handlers.delete(type);
    };
  }

  /** How many listeners the bus holds, across every event (restart diagnostics). */
  listenerCount(): number {
    let n = 0;
    for (const list of this.handlers.values()) n += list.length;
    return n;
  }

  /** Drop every listener (tests). */
  clear(): void {
    this.handlers = new Map();
  }
}

/** The run's bus (#593 B.1): each run's listeners hear only that run's events. */
export const runEvents = defineRunState('game-events', () => new GameEventBus());

/**
 * The active run's bus, by its old name: `on` / `emit` / `clear` resolve the
 * active run at the call (the browser's, unless a headless run is stepping).
 * An unsubscribe returned by `on` keeps its own bus.
 */
// run-state: session — a stateless facade: every call resolves the active run's bus
export const gameEvents: Pick<GameEventBus, 'emit' | 'on' | 'clear'> = {
  emit(type, detail) {
    runEvents().emit(type, detail);
  },
  on(type, handler) {
    return runEvents().on(type, handler);
  },
  clear() {
    runEvents().clear();
  },
};
