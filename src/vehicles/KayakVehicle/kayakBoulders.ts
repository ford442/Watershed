/**
 * kayakBoulders.ts — the mid-channel rocks a kayak run has to read (#659 B).
 *
 * The level's own rocks stand on the banks, out of the water, so the solver's field had no slack
 * water to catch. A kayak run stands one or two boulders in each segment's channel: solid to the
 * hull, and stamped into the SWE bed (sweObstacles.ts), so the eddy behind each and the line along
 * it are the solver's own. Placement is a pure function of the segment's frame and index. Only a
 * kayak run has them; a runner's or a raft's water is untouched.
 */
import { WATER_LEVEL } from '../../constants/game';
import { createRng } from '../../math/random';
import type { SegmentFrame } from '../../systems/map/segmentFrames';
import type { BathymetrySource } from '../../systems/water/bathymetrySampler';

export interface KayakBoulder {
  x: number;
  /** The still-water sheet at the rock. */
  sheetY: number;
  z: number;
  radius: number;
}

export const BOULDER = {
  /** The first segments are clear: the put-in. */
  FIRST_SEGMENT: 2,
  /** How far off the centre line (m). */
  OFFSET_MIN: 1.4,
  OFFSET_MAX: 3.4,
  RADIUS_MIN: 0.7,
  RADIUS_MAX: 1.1,
  /** Chance of a second rock in a segment. */
  SECOND_CHANCE: 0.35,
  /** Water at least this deep where it stands (m below still). */
  MIN_DEPTH: 0.35,
  /** The top stands this far out of the water (m), its foot well below. */
  FREEBOARD: 0.45,
  HALF_HEIGHT: 1,
} as const;

/** The point and unit tangent at `t` (0–1) on the frame's centre line. */
function centreAt(frame: SegmentFrame, t: number): { x: number; y: number; z: number; tx: number; tz: number } {
  const last = frame.samples.length - 1;
  const at = Math.min(last - 1e-6, Math.max(0, t * last));
  const i = Math.floor(at);
  const f = at - i;
  const a = frame.samples[i]!;
  const b = frame.samples[i + 1]!;
  const tx = b[0] - a[0];
  const tz = b[2] - a[2];
  const l = Math.hypot(tx, tz) || 1;
  return { x: a[0] + tx * f, y: a[1] + (b[1] - a[1]) * f, z: a[2] + tz * f, tx: tx / l, tz: tz / l };
}

/** The segment's boulders. `bed` is its bathymetry: a spot that is not under water is left empty. */
export function layoutKayakBoulders(frame: SegmentFrame, bed: BathymetrySource): KayakBoulder[] {
  if (frame.index < BOULDER.FIRST_SEGMENT || frame.gapT !== undefined || frame.samples.length < 2) return [];
  const rng = createRng(frame.index * 7919 + 31);
  const count = rng() < BOULDER.SECOND_CHANCE ? 2 : 1;
  const out: KayakBoulder[] = [];
  for (let k = 0; k < count; k += 1) {
    const t = count === 1 ? 0.3 + rng() * 0.4 : 0.22 + k * 0.4 + rng() * 0.15;
    const side = rng() < 0.5 ? -1 : 1;
    const offset = BOULDER.OFFSET_MIN + rng() * (BOULDER.OFFSET_MAX - BOULDER.OFFSET_MIN);
    const radius = BOULDER.RADIUS_MIN + rng() * (BOULDER.RADIUS_MAX - BOULDER.RADIUS_MIN);
    const c = centreAt(frame, t);
    const x = c.x - c.tz * side * offset;
    const z = c.z + c.tx * side * offset;
    const depth = bed.sampleBed(x, z);
    if (depth === null || depth > -BOULDER.MIN_DEPTH) continue;
    out.push({ x, sheetY: c.y + WATER_LEVEL, z, radius });
  }
  return out;
}
