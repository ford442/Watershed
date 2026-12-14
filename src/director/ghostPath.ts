/**
 * ghostPath.ts — a ghost's recorded positions as a path on its own timeline.
 *
 * The ghost is the whole run, known before frame 0, so a Director camera can
 * look ahead: where the player goes next (the chase camera's line), where to
 * park a camera (the water camera's leapfrog), and where the big drops are
 * (the flyby). A replay of a human run follows the ghost to within what a 10 Hz
 * window says of 60 Hz input, which is plenty for framing; the camera's subject
 * is always the live body.
 */
import { GHOST_FLOATS_PER_SAMPLE, GHOST_SAMPLE_HZ, type DecodedGhost } from '../systems/ghost/ghostCodec';
import type { Vec3 } from './directorTypes';

export interface GhostPath {
  /** x, y, z per sample. */
  readonly xyz: Float32Array;
  readonly count: number;
  /** Sample spacing, ms. */
  readonly stepMs: number;
  /** Time of the last sample, ms. */
  readonly durationMs: number;
}

export function ghostPathFromGhost(ghost: DecodedGhost): GhostPath {
  const count = ghost.sampleCount;
  const xyz = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const o = i * GHOST_FLOATS_PER_SAMPLE;
    xyz[i * 3] = ghost.samples[o];
    xyz[i * 3 + 1] = ghost.samples[o + 1];
    xyz[i * 3 + 2] = ghost.samples[o + 2];
  }
  return ghostPathFromPoints(xyz, 1000 / GHOST_SAMPLE_HZ);
}

export function ghostPathFromPoints(xyz: Float32Array, stepMs: number): GhostPath {
  const count = Math.floor(xyz.length / 3);
  return { xyz, count, stepMs, durationMs: Math.max(0, count - 1) * stepMs };
}

/** The path's position at `tMs` (linear between samples, clamped to the ends) into `out`. */
export function samplePath(path: GhostPath, tMs: number, out: Vec3): Vec3 {
  if (path.count === 0) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    return out;
  }
  const f = Math.min(Math.max(tMs / path.stepMs, 0), path.count - 1);
  const i = Math.min(Math.floor(f), path.count - 2);
  if (i < 0) {
    out.x = path.xyz[0];
    out.y = path.xyz[1];
    out.z = path.xyz[2];
    return out;
  }
  const u = f - i;
  const a = i * 3;
  const b = a + 3;
  out.x = path.xyz[a] + (path.xyz[b] - path.xyz[a]) * u;
  out.y = path.xyz[a + 1] + (path.xyz[b + 1] - path.xyz[a + 1]) * u;
  out.z = path.xyz[a + 2] + (path.xyz[b + 2] - path.xyz[a + 2]) * u;
  return out;
}

/** A stretch where the path falls fast: a waterfall, a slide, a jump off a shelf. */
export interface PathDrop {
  startMs: number;
  endMs: number;
  /** Metres fallen over the stretch. */
  fall: number;
}

/** Average descent (m/s) a stretch must hold to count as a drop. */
const DROP_DESCENT_MPS = 7;
/** A drop at least this many metres high is worth a flyby. */
const DROP_MIN_FALL_M = 4;

/**
 * The path's big drops, in time order: runs of samples falling faster than
 * `DROP_DESCENT_MPS`, joined across gaps of one sample, kept when they fall at
 * least `DROP_MIN_FALL_M`.
 */
export function findPathDrops(path: GhostPath): PathDrop[] {
  const drops: PathDrop[] = [];
  const stepSec = path.stepMs / 1000;
  let start = -1;
  let gap = 0;
  const close = (endIndex: number) => {
    const fall = path.xyz[start * 3 + 1] - path.xyz[endIndex * 3 + 1];
    if (fall >= DROP_MIN_FALL_M) drops.push({ startMs: start * path.stepMs, endMs: endIndex * path.stepMs, fall });
    start = -1;
    gap = 0;
  };
  for (let i = 0; i + 1 < path.count; i += 1) {
    const descent = (path.xyz[i * 3 + 1] - path.xyz[(i + 1) * 3 + 1]) / stepSec;
    if (descent >= DROP_DESCENT_MPS) {
      if (start < 0) start = i;
      gap = 0;
    } else if (start >= 0) {
      gap += 1;
      if (gap > 1) close(i - gap + 1);
    }
  }
  if (start >= 0) close(path.count - 1 - gap);
  return drops;
}
