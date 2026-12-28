/**
 * readWater.ts — the "read the water" assist's reading of the surface field (#659 C.3): which
 * water is the tongue, an eddy line, or an eddy. One set of thresholds, read by the water
 * material's overlay (materials/water/readWaterNode.ts, per fragment) and by the HUD chip (at the
 * boat). Speeds are the solver's (m/s): in a headless probe most wet cells run near 0.7, a rapid
 * reaches 3, and flat pond water never reaches the tongue's threshold — as it should not.
 */
import { sampleSweFlowAt, type FlowAt } from './sweStageProbe';
import { smoothstep } from '../../math/scalar';

export const READ_WATER = {
  /** How far out (m) each way the gradient and the fast water nearby are read. */
  REACH: 1.5,
  /** Speed at which the tongue starts to show, and where it is full. */
  TONGUE_LO: 0.85,
  TONGUE_HI: 1.4,
  /** Change in speed per metre that makes an eddy line. */
  LINE_LO: 0.18,
  LINE_HI: 0.4,
  /** Downstream speed (−w) under which water is slack, … */
  SLACK_LO: 0.2,
  SLACK_HI: 0.45,
  /** …which is an eddy only beside water at least this fast. */
  NEAR_LO: 0.6,
  NEAR_HI: 0.9,
  /** Depth (m) below which a cell is bank, not water. */
  DRY: 0.05,
  /** A reading under this weight is not named. */
  NAMED: 0.5,
} as const;

export type WaterReading = 'tongue' | 'line' | 'eddy';

/** A shape per reading, so the word never leans on the overlay's colour (#558 C.1). */
export const WATER_GLYPH: Record<WaterReading, string> = { tongue: '▼', line: '≋', eddy: '○' };

/** The reading for a cell's speed, downstream speed, speed gradient and fastest neighbour. */
export function classifyWater(speed: number, down: number, gradient: number, near: number): WaterReading | null {
  const R = READ_WATER;
  const line = smoothstep(gradient, R.LINE_LO, R.LINE_HI);
  if (line >= R.NAMED) return 'line';
  const eddy = (1 - smoothstep(down, R.SLACK_LO, R.SLACK_HI)) * smoothstep(near, R.NEAR_LO, R.NEAR_HI);
  if (eddy >= R.NAMED) return 'eddy';
  return smoothstep(speed, R.TONGUE_LO, R.TONGUE_HI) >= R.NAMED ? 'tongue' : null;
}

// run-state: scratch — written before every read, inside one call
const here: FlowAt = { u: 0, w: 0 };
// run-state: scratch — written before every read, inside one call
const tap: FlowAt = { u: 0, w: 0 };
const OFFSETS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
// run-state: scratch — written before every read, inside one call
const around = [0, 0, 0, 0];

/** The reading at world (x, z); null off the field, on dry ground, or in unremarkable water. */
export function readWaterAt(x: number, z: number): WaterReading | null {
  if (!sampleSweFlowAt(x, z, here)) return null;
  let near = 0;
  for (let i = 0; i < OFFSETS.length; i += 1) {
    const [dx, dz] = OFFSETS[i]!;
    if (!sampleSweFlowAt(x + dx * READ_WATER.REACH, z + dz * READ_WATER.REACH, tap)) return null;
    around[i] = Math.hypot(tap.u, tap.w);
    near = Math.max(near, around[i]!);
  }
  const gradient = Math.hypot(around[0]! - around[1]!, around[2]! - around[3]!) / (2 * READ_WATER.REACH);
  return classifyWater(Math.hypot(here.u, here.w), -here.w, gradient, near);
}
