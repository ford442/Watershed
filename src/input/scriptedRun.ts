/**
 * scriptedRun.ts — `?input=script:<url>` / `?replay=<ghost>` mode and deterministic CI stepping (#486 A).
 *
 * With a script in the URL the Canvas boots `frameloop="never"` (App.tsx), and
 * the only thing that advances the sim is `stepScripted(n)`: n sim frames at
 * the fixed 1/60 s dt through R3F's `advance()` — hub tick, SimCore (which
 * steps the Rapier world and the runner, #556 A), every other useFrame
 * subscriber — with the renderer stubbed out on all but the last frame. Not rendering 59 of every 60 frames is what turns a ~40 s
 * SwiftShader run into seconds.
 *
 * Timestamps are sim time (`frame × dt`), never wall time, so two runs of one
 * script feed every subscriber the same deltas.
 *
 * The gameplay systems are not stepped here: `<SimCoreTick />` (a useFrame at
 * −90) feeds each frame's delta to SimCore, and for the length of a stepped run
 * the core is in scripted mode, where one frame is exactly one fixed step —
 * the same `runSimCore().step()` a real frame's accumulator calls.
 */

import type { RootState } from '@react-three/fiber';
import { INPUT_FIXED_DT_MS } from './InputFrame';
import { isGhostRecording } from '../systems/ghost/GhostRecorder';
import { runSimCore } from '../sim/core/SimCore';
import { currentSearch } from '../config/queryFlags';

const SCRIPT_PREFIX = 'script:';

/**
 * A hair over zero so the first frame's delta is dt + ε: a fixed-step
 * accumulator fed the frame delta steps exactly once per frame instead of
 * skipping one on a float round-down and doubling up the next. (Rapier's was
 * the reason; SimCore steps the world now, but frame-delta readers remain.)
 */
const ACCUMULATOR_BIAS_SEC = 1e-6;

/** `?input=script:<url>` → `<url>`, else null. */
export function getInputScriptUrl(search: string = currentSearch()): string | null {
  const value = new URLSearchParams(search).get('input');
  if (!value || !value.startsWith(SCRIPT_PREFIX)) return null;
  const url = value.slice(SCRIPT_PREFIX.length);
  return url.length > 0 ? url : null;
}

/**
 * `?director=saved`: the ghost the results screen stored for Director mode
 * (`'watershed.director.ghost'` in the device store) rather than a file at a URL.
 */
export const DIRECTOR_SAVED_GHOST = 'saved';

/**
 * `?replay=<ghost-url>` → the ghost file's URL, else null. Same-origin only
 * (like `?ghost=`): a replay plays a run's recorded inputs, so it must come
 * from where the game is served. A Director page (`?director=<ghost-url>|saved`,
 * src/director/) is a replay too: its source is returned here, so the
 * autostart, the input track and the scripted clock are the replay's own.
 * `saved` (`DIRECTOR_SAVED_GHOST`) passes through as itself.
 */
export function getReplayGhostUrl(search: string = currentSearch()): string | null {
  const params = new URLSearchParams(search);
  const value = params.get('replay') ?? params.get('director');
  if (!value || value === DIRECTOR_SAVED_GHOST || typeof window === 'undefined') return value || null;
  try {
    const url = new URL(value, window.location.href);
    return url.origin === window.location.origin ? url.href : null;
  } catch {
    return null;
  }
}

/** Boot-time and constant for the page: a scripted (or replay) page never takes keyboard play. */
export function isScriptedInputMode(search?: string): boolean {
  return getInputScriptUrl(search) !== null || getReplayGhostUrl(search) !== null;
}

/**
 * The run is live once the ghost recorder is running and the vehicle body
 * exists — the same clock the splits are read off. Script frame 0 is the
 * first sim frame for which this holds.
 */
export function isScriptedRunLive(vehicleBody: unknown): boolean {
  return isGhostRecording() && vehicleBody != null;
}

/** The devices a script can be shaped like. */
export type ScriptedDevice = 'keyboard-mouse' | 'gamepad' | 'touch';

// run-state: session — the page's one input script says once which device it is shaped like
let scriptedDevice: ScriptedDevice | null = null;

export function setScriptedDevice(device: ScriptedDevice | null): void {
  scriptedDevice = device;
}

/** The device the loaded input script is shaped like, or null (none loaded, or it does not say). */
export function getScriptedDevice(): ScriptedDevice | null {
  return scriptedDevice;
}

type Stepper = (n: number) => number;
let stepper: Stepper | null = null;

/** Sim seconds stepped so far: what a fixed-clock run's frames are stamped with. */
export interface FixedStepClock {
  simTimeSec: number;
}

/** The scripted page's clock. A league run brings its own (experience/league/leagueClock.ts). */
const scriptedClock: FixedStepClock = { simTimeSec: 0 };

/** Registered by <InputHubTick /> from inside the Canvas. */
export function setScriptedStepper(next: Stepper | null): void {
  stepper = next;
}

/**
 * Advance `n` sim frames, rendering only the last. Returns frames advanced
 * (0 when no Canvas is up or the loop is not `frameloop="never"`).
 */
export function stepScripted(n: number): number {
  if (!stepper) return 0;
  return stepper(Math.max(0, Math.floor(n)));
}

/**
 * The stepper body, given the live R3F root state. `frame` wraps each frame's advance and says
 * whether to go on: false stops there (the frame it ran has counted). Without one, `n` frames run
 * back to back and React commits what they set once the caller's task ends.
 */
export function stepRootFrames(
  getState: () => RootState,
  n: number,
  clock: FixedStepClock = scriptedClock,
  frame?: (advance: () => void) => boolean,
): number {
  const state = getState();
  if (state.frameloop !== 'never' || n <= 0) return 0;
  const gl = state.gl as unknown as { render: (...args: unknown[]) => unknown };
  const ownRender = Object.prototype.hasOwnProperty.call(gl, 'render');
  const render = gl.render;
  const skipRender = () => undefined;
  const dtSec = INPUT_FIXED_DT_MS / 1000;
  const wasScripted = runSimCore().isScripted();
  runSimCore().setScripted(true);
  const advance = () => {
    clock.simTimeSec += dtSec;
    state.advance(clock.simTimeSec + ACCUMULATOR_BIAS_SEC);
  };
  let stepped = 0;
  try {
    while (stepped < n) {
      gl.render = stepped === n - 1 ? render : skipRender;
      stepped += 1;
      if (!frame) advance();
      else if (!frame(advance)) break;
    }
  } finally {
    runSimCore().setScripted(wasScripted);
    if (ownRender) gl.render = render;
    else delete (gl as Partial<typeof gl>).render;
  }
  return stepped;
}

/** Sim seconds stepped so far on this page. */
export function getScriptedSimTimeSec(): number {
  return scriptedClock.simTimeSec;
}
