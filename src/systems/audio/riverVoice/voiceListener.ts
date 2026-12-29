/**
 * voiceListener.ts — where the river voice listens from, for the SWE host.
 *
 * The river voice's frames are built in the sim worker from the field it just
 * stepped (sim/riverVoiceFrame.ts), around the listener. The worker cannot see
 * the camera, so the main thread's voice (riverVoice.ts) writes the camera's
 * pose here every render frame, and sweHost puts it on the STEP it already posts
 * — no extra message, and the audio itself never comes back through this thread.
 *
 * `active` is false while no voice is connected: the STEP then carries no
 * listener and the worker computes no frame.
 */

/** The listener's pose on the main thread, in world space. */
export interface VoiceListenerPose {
  active: boolean;
  x: number;
  y: number;
  z: number;
  /** Unit heading on XZ (where the camera looks). */
  fx: number;
  fz: number;
  /** Velocity on XZ (m/s). */
  vx: number;
  vz: number;
}

// run-state: session — the page's one audio listener (a headless run has none and never activates it)
const pose: VoiceListenerPose = { active: false, x: 0, y: 0, z: 0, fx: 0, fz: -1, vx: 0, vz: 0 };

/** The live pose (read-only to callers; written through the setters below). */
export function readVoiceListener(): Readonly<VoiceListenerPose> {
  return pose;
}

/**
 * The camera this render frame: position, look direction (`dirX/Y/Z`, unit) and
 * the ground part of the camera's own up axis (`upX/Z`, matrixWorld column 1).
 * The heading is the ground part of `dir − dirY · up`: equal to the look
 * direction's when the camera is level, and still the way the screen faces
 * when it looks straight down (the top-down view without pointer lock) or
 * up, where the look direction alone has no ground part left to normalize.
 * Its weight along the true heading is cos θ + sin² θ at any pitch θ, so it
 * never vanishes or flips. A non-finite value keeps the previous pose.
 */
export function setVoiceListener(
  x: number,
  y: number,
  z: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  upX: number,
  upZ: number,
  vx: number,
  vz: number,
): void {
  if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) return;
  pose.x = x;
  pose.y = y;
  pose.z = z;
  const fx = dirX - dirY * upX;
  const fz = dirZ - dirY * upZ;
  const len = Math.hypot(fx, fz);
  if (len > 1e-6) {
    pose.fx = fx / len;
    pose.fz = fz / len;
  }
  pose.vx = Number.isFinite(vx) ? vx : 0;
  pose.vz = Number.isFinite(vz) ? vz : 0;
}

export function setVoiceListenerActive(active: boolean): void {
  pose.active = active;
}

// run-state: session — splash energy for the voice alone, gathered until the next STEP takes it
const splash = { left: 0, right: 0 };

/**
 * A splash the river voice should hear that the field did not take (#659 D: a kayak's blade
 * entry or hull slap). The same energy scale as the field's own splashes (|η| · dx², m³); it
 * never reaches the solver, so it cannot move the water a run replays.
 */
export function addVoiceSplash(side: 'left' | 'right', energy: number): void {
  if (!pose.active || !(energy > 0)) return;
  splash[side] = Math.min(1, splash[side] + energy);
}

/** The energy gathered since the last call; the STEP that carries it clears it. */
export function takeVoiceSplash(): { left: number; right: number } {
  const taken = { left: splash.left, right: splash.right };
  splash.left = 0;
  splash.right = 0;
  return taken;
}

/**
 * Hears the steps of a field this thread steps itself (sim/mainVoiceFrames.ts, a clocked run). The
 * types are the caller's: this module knows neither the solver nor the frame.
 */
export interface VoiceStepTap<Grid = unknown, Step = unknown, Listener = unknown> {
  /** η added to a cell before the step. */
  splash(index: number, amount: number): void;
  stepped(grid: Grid, step: Step, listener: Listener | null, discharge: number | null): void;
}

// run-state: session — the page's one voice, linked for as long as it plays
let tap: VoiceStepTap<never, never, never> | null = null;

export function setVoiceStepTap<G, S, L>(next: VoiceStepTap<G, S, L> | null): void {
  tap = next as VoiceStepTap<never, never, never> | null;
}

export function getVoiceStepTap<G, S, L>(): VoiceStepTap<G, S, L> | null {
  return tap as VoiceStepTap<G, S, L> | null;
}
