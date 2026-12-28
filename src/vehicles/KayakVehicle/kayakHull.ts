/**
 * kayakHull.ts — the kayak's collider and the points along its keel the river pushes on
 * (#659 B.1, the raftHull.ts pattern). Plain data and pure functions.
 *
 * Seven points, bow to stern. Edging slides them toward the edged side and lifts the ends (they
 * grip less), which is all "carving into a turn" is to the water model.
 */
import { KAYAK_EDGE, KAYAK_WATER } from './kayakTuning';

/** Each point's place along the keel (hull −z is forward) and its share of the hull. */
export const KAYAK_KEEL: ReadonlyArray<{ readonly z: number; readonly share: number }> = [
  { z: -1.25, share: 0.55 },
  { z: -0.85, share: 0.8 },
  { z: -0.42, share: 1 },
  { z: 0, share: 1.1 },
  { z: 0.42, share: 1 },
  { z: 0.85, share: 0.8 },
  { z: 1.25, share: 0.55 },
];

const SHARE_TOTAL = KAYAK_KEEL.reduce((sum, p) => sum + p.share, 0);

/** One point, in the hull's frame, with the fraction of the hull it stands for. */
export interface KeelPoint {
  x: number;
  z: number;
  /** Fraction of the mass whose weight it floats (sums to 1 over the keel). */
  lift: number;
  /** Fraction of the hull's grip on the water it carries (less than `lift` at an edged hull's ends). */
  grip: number;
}

export function createKeelPoints(): KeelPoint[] {
  return KAYAK_KEEL.map(() => ({ x: 0, z: 0, lift: 0, grip: 0 }));
}

/** The keel points for an edge of `edge01` (−1…1, right positive), into `out`. */
export function keelPointsInto(edge01: number, out: KeelPoint[]): KeelPoint[] {
  const e = Math.max(-1, Math.min(1, edge01));
  for (let i = 0; i < KAYAK_KEEL.length; i += 1) {
    const p = KAYAK_KEEL[i]!;
    const q = out[i]!;
    // −1 at the bow tip, +1 at the stern tip.
    const aft = p.z / KAYAK_KEEL[KAYAK_KEEL.length - 1]!.z;
    const end = Math.abs(aft);
    q.x = e * KAYAK_EDGE.KEEL_SHIFT;
    q.z = p.z;
    q.lift = p.share / SHARE_TOTAL;
    q.grip = q.lift * (1 + KAYAK_WATER.SKEG * aft) * (1 - Math.abs(e) * KAYAK_EDGE.END_RELEASE * end * end);
  }
  return out;
}
