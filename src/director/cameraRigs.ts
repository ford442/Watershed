/**
 * cameraRigs.ts — Director mode's cameras as a pure step: (mode, the frame's
 * time and the player's pose, the ghost's path) → a camera pose.
 *
 * Deterministic by construction: the step reads only its arguments and the
 * rig's own state, and is fed the fixed 1/60 s frame time, so two exports of
 * one ghost frame every shot identically. Smoothing is exponential in that
 * fixed dt; a cut (a new shot) snaps instead of smoothing across it.
 *
 * Nothing here is sim state. The pose is drawn from a separate camera
 * (rendering/viewCamera.ts); the runner keeps the gameplay camera.
 */
import { findPathDrops, samplePath, type GhostPath, type PathDrop } from './ghostPath';
import { sampleRail } from './rail';
import { vec3, type CameraPose, type DirectorCameraMode, type RailKeyframe, type Vec3 } from './directorTypes';

/** A shot is one camera placement; changing it is a cut. */
export type DirectorShot = 'chase' | 'drone' | 'water' | 'flyby' | 'rail';

export interface RigInput {
  /** Ghost time of this frame, ms from frame 0. */
  tMs: number;
  /** The frame's step (the fixed 1/60 s on an export). */
  dtSec: number;
  /** The live body. */
  player: Vec3;
  /** Its velocity (m/s); the fallback heading when the path has none. */
  velocity: Vec3;
  /** Water surface height at (x, z), null where unknown (the camera then uses the body's height). */
  waterY: ((x: number, z: number) => number | null) | null;
}

export interface RigContext {
  path: GhostPath | null;
  drops: readonly PathDrop[];
  /** Normalized rail keyframes (rail.ts). */
  rail: readonly RailKeyframe[];
}

export interface RigState {
  shot: DirectorShot | null;
  /** Smoothed pose (what was drawn last frame). */
  pose: CameraPose;
  /** The water camera's parked spot and the path time it was placed for. */
  anchor: Vec3;
  anchorMs: number;
  /** The flyby camera's spot for the drop it is covering. */
  flybyFor: PathDrop | null;
}

export const DEFAULT_FOV = 70;
/** Seconds per shot when `auto` cuts. */
export const AUTO_SHOT_SECONDS = 7;
/** Flyby covers a drop from this long before it starts to this long after it ends. */
const FLYBY_LEAD_MS = 1800;
const FLYBY_TAIL_MS = 2200;
const AUTO_CYCLE: readonly DirectorShot[] = ['chase', 'drone', 'water'];

export function createRigContext(path: GhostPath | null, rail: readonly RailKeyframe[] = []): RigContext {
  return { path, drops: path ? findPathDrops(path) : [], rail };
}

export function createRigState(): RigState {
  return {
    shot: null,
    pose: { position: vec3(), target: vec3(), fov: DEFAULT_FOV },
    anchor: vec3(),
    anchorMs: -Infinity,
    flybyFor: null,
  };
}

/** The drop whose flyby window holds `tMs`, if any. */
export function dropAt(drops: readonly PathDrop[], tMs: number): PathDrop | null {
  for (const d of drops) {
    if (tMs >= d.startMs - FLYBY_LEAD_MS && tMs <= d.endMs + FLYBY_TAIL_MS) return d;
  }
  return null;
}

/** Which shot `mode` uses at `tMs`; null for `player` (draw from the gameplay camera). */
export function shotFor(mode: DirectorCameraMode, ctx: RigContext, tMs: number): DirectorShot | null {
  switch (mode) {
    case 'player':
      return null;
    case 'rail':
      return ctx.rail.length > 0 ? 'rail' : 'chase';
    case 'flyby':
      return dropAt(ctx.drops, tMs) ? 'flyby' : 'chase';
    case 'auto': {
      if (dropAt(ctx.drops, tMs)) return 'flyby';
      const index = Math.floor(Math.max(0, tMs) / (AUTO_SHOT_SECONDS * 1000)) % AUTO_CYCLE.length;
      return AUTO_CYCLE[index];
    }
    default:
      return mode;
  }
}

const _a = vec3();
const _b = vec3();
const _heading = vec3();
const _desired: CameraPose = { position: vec3(), target: vec3(), fov: DEFAULT_FOV };

/** Unit horizontal heading at `tMs`: the ghost's line ahead, else the velocity, else downstream. */
export function headingAt(ctx: RigContext, input: RigInput, out: Vec3): Vec3 {
  let dx = 0;
  let dz = 0;
  if (ctx.path && ctx.path.count > 1) {
    samplePath(ctx.path, input.tMs + 600, _a);
    samplePath(ctx.path, input.tMs - 200, _b);
    dx = _a.x - _b.x;
    dz = _a.z - _b.z;
  }
  if (dx * dx + dz * dz < 0.25) {
    dx = input.velocity.x;
    dz = input.velocity.z;
  }
  const len = Math.hypot(dx, dz);
  if (!(len > 1e-3)) {
    out.x = 0;
    out.y = 0;
    out.z = -1;
    return out;
  }
  out.x = dx / len;
  out.y = 0;
  out.z = dz / len;
  return out;
}

function setPose(pose: CameraPose, px: number, py: number, pz: number, tx: number, ty: number, tz: number, fov: number) {
  pose.position.x = px;
  pose.position.y = py;
  pose.position.z = pz;
  pose.target.x = tx;
  pose.target.y = ty;
  pose.target.z = tz;
  pose.fov = fov;
}

function waterHeight(input: RigInput, x: number, z: number): number {
  const y = input.waterY?.(x, z);
  return y !== null && y !== undefined && Number.isFinite(y) ? y : input.player.y;
}

/** The shot's ideal pose this frame (before smoothing). */
function desiredPose(shot: DirectorShot, ctx: RigContext, state: RigState, input: RigInput, out: CameraPose): void {
  const p = input.player;
  const h = headingAt(ctx, input, _heading);
  // Right of the heading (Y up): (−h.z, 0, h.x).
  const sx = -h.z;
  const sz = h.x;
  switch (shot) {
    case 'chase':
      setPose(out, p.x - h.x * 7, p.y + 2.6, p.z - h.z * 7, p.x + h.x * 8, p.y + 0.6, p.z + h.z * 8, 68);
      return;
    case 'drone': {
      // A slow swing from one bank to the other.
      const swing = Math.sin(input.tMs / 9000) * 0.6;
      const side = 11 * Math.cos(swing);
      const back = 6 + 6 * Math.sin(swing);
      setPose(out, p.x + sx * side - h.x * back, p.y + 13, p.z + sz * side - h.z * back, p.x + h.x * 4, p.y, p.z + h.z * 4, 55);
      return;
    }
    case 'water': {
      // Park a few metres off the line the ghost takes ~2.5 s ahead; move on once the player is past it.
      const ahead = (state.anchor.x - p.x) * h.x + (state.anchor.z - p.z) * h.z;
      if (state.anchorMs === -Infinity || ahead < -4 || ahead > 80) {
        const along = ctx.path && ctx.path.count > 1 ? samplePath(ctx.path, input.tMs + 2500, _a) : null;
        const ax = (along?.x ?? p.x + h.x * 30) + sx * 2.4;
        const az = (along?.z ?? p.z + h.z * 30) + sz * 2.4;
        state.anchor.x = ax;
        state.anchor.z = az;
        state.anchor.y = waterHeight(input, ax, az) + 0.35;
        state.anchorMs = input.tMs;
      }
      setPose(out, state.anchor.x, state.anchor.y, state.anchor.z, p.x, p.y + 0.9, p.z, 62);
      return;
    }
    case 'flyby': {
      const drop = dropAt(ctx.drops, input.tMs);
      if (drop && drop !== state.flybyFor && ctx.path) {
        // Beside the drop, halfway down, off to the side of its line.
        const top = samplePath(ctx.path, drop.startMs, _a);
        const bottom = samplePath(ctx.path, drop.endMs, _b);
        let dx = bottom.x - top.x;
        let dz = bottom.z - top.z;
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        state.anchor.x = (top.x + bottom.x) / 2 - dz * 16 + dx * 4;
        state.anchor.y = (top.y + bottom.y) / 2 + 2;
        state.anchor.z = (top.z + bottom.z) / 2 + dx * 16 + dz * 4;
        state.flybyFor = drop;
      }
      setPose(out, state.anchor.x, state.anchor.y, state.anchor.z, p.x, p.y + 0.5, p.z, 60);
      return;
    }
    case 'rail':
      if (!sampleRail(ctx.rail, input.tMs, out)) desiredPose('chase', ctx, state, input, out);
      return;
  }
}

/** Per-shot follow rate (1/s); parked shots (water, flyby, rail) only turn. */
const FOLLOW_RATE: Record<DirectorShot, number> = { chase: 5, drone: 1.6, water: 0, flyby: 0, rail: 0 };
const AIM_RATE: Record<DirectorShot, number> = { chase: 7, drone: 3, water: 12, flyby: 10, rail: 0 };

function approach(current: Vec3, target: Vec3, k: number): void {
  current.x += (target.x - current.x) * k;
  current.y += (target.y - current.y) * k;
  current.z += (target.z - current.z) * k;
}

function copyVec(into: Vec3, from: Vec3): void {
  into.x = from.x;
  into.y = from.y;
  into.z = from.z;
}

/**
 * Advance the rig one frame. Returns the pose to draw from (the rig's own
 * object, rewritten each call), or null for `player` mode.
 */
export function stepRig(mode: DirectorCameraMode, ctx: RigContext, state: RigState, input: RigInput): CameraPose | null {
  const shot = shotFor(mode, ctx, input.tMs);
  if (shot === null) {
    state.shot = null;
    return null;
  }
  const cut = shot !== state.shot;
  if (cut) {
    state.anchorMs = -Infinity;
    state.flybyFor = null;
  }
  desiredPose(shot, ctx, state, input, _desired);
  const pose = state.pose;
  const follow = FOLLOW_RATE[shot];
  const aim = AIM_RATE[shot];
  if (cut || follow === 0) copyVec(pose.position, _desired.position);
  else approach(pose.position, _desired.position, 1 - Math.exp(-follow * input.dtSec));
  if (cut || aim === 0) copyVec(pose.target, _desired.target);
  else approach(pose.target, _desired.target, 1 - Math.exp(-aim * input.dtSec));
  pose.fov = _desired.fov;
  state.shot = shot;
  return pose;
}
