/**
 * hazardPath — the centreline downstream of a hazard's anchor, as a polyline (#610).
 *
 * A jam's logs and an ice bridge's chunks move on the river, not on a straight
 * line through the rock: debris is placed by `(distance downstream, metres right)`
 * and this turns that into world x / y / z along the segments the treadmill holds.
 * Built once per change of the live frames (never per step) from the segment
 * frames' own centreline samples, so it follows `?seed=` like every other
 * authored anchor. Where the next segment is not on the treadmill the path runs
 * straight on along its last direction, so a piece never stops short of its reach.
 *
 * Pure: frames in, arrays out. No three, no globals.
 */
import { resolveSegmentAnchor, type SegmentFrame } from '../map/segmentFrames';

/** Polyline points `x, y, z` with the arclength to each (`cum[0]` = 0), metres. */
export interface DownstreamPath {
  readonly points: Float32Array;
  readonly cum: Float32Array;
  readonly count: number;
}

/**
 * The path from `(startIndex, startT)` down `length` metres. Null when the start
 * segment has no frame. `frameAt` is `getSegmentFrame`.
 */
export function buildDownstreamPath(
  frameAt: (segmentIndex: number) => SegmentFrame | null,
  startIndex: number,
  startT: number,
  length: number,
): DownstreamPath | null {
  const first = frameAt(startIndex);
  if (!first) return null;
  const xs: number[] = [];
  const cum: number[] = [];
  const push = (x: number, y: number, z: number): void => {
    const n = xs.length / 3;
    const step = n === 0 ? 0 : Math.hypot(x - xs[3 * n - 3]!, z - xs[3 * n - 1]!);
    // Skip a duplicate point (the seam between two segments repeats one).
    if (n > 0 && step < 1e-4) return;
    xs.push(x, y, z);
    cum.push(n === 0 ? 0 : cum[n - 1]! + step);
  };
  const anchor = resolveSegmentAnchor(first, { t: startT, lateral: 0 });
  push(anchor[0], anchor[1], anchor[2]);
  let frame: SegmentFrame | null = first;
  let from = startT;
  for (let guard = 0; frame && guard < 8 && cum[cum.length - 1]! < length; guard += 1) {
    const samples = frame.samples;
    for (let i = 0; i < samples.length; i += 1) {
      if (i / (samples.length - 1) <= from + 1e-9) continue;
      const p = samples[i]!;
      push(p[0], p[1], p[2]);
    }
    frame = frameAt(frame.index + 1);
    from = 0;
  }
  const n = xs.length / 3;
  if (n < 2) return null;
  // Run on straight past the last known point, so the reach is always covered.
  const last = cum[n - 1]!;
  if (last < length) {
    const dx = xs[3 * n - 3]! - xs[3 * n - 6]!;
    const dz = xs[3 * n - 1]! - xs[3 * n - 4]!;
    const dy = xs[3 * n - 2]! - xs[3 * n - 5]!;
    const run = Math.max(1e-6, cum[n - 1]! - cum[n - 2]!);
    const more = length - last;
    push(xs[3 * n - 3]! + (dx / run) * more, xs[3 * n - 2]! + (dy / run) * more, xs[3 * n - 1]! + (dz / run) * more);
  }
  return { points: Float32Array.from(xs), cum: Float32Array.from(cum), count: xs.length / 3 };
}

/**
 * World x / y / z at `along` metres down the path and `lateral` metres to the
 * right of the centreline (negative = left bank), written into `out`.
 */
export function pathPointAt(path: DownstreamPath, along: number, lateral: number, out: [number, number, number]): void {
  const { points, cum, count } = path;
  const s = Math.min(cum[count - 1]!, Math.max(0, along));
  let i = 0;
  while (i < count - 2 && cum[i + 1]! < s) i += 1;
  const span = Math.max(1e-6, cum[i + 1]! - cum[i]!);
  const k = Math.min(1, Math.max(0, (s - cum[i]!) / span));
  const ax = points[3 * i]!;
  const ay = points[3 * i + 1]!;
  const az = points[3 * i + 2]!;
  const bx = points[3 * i + 3]!;
  const by = points[3 * i + 4]!;
  const bz = points[3 * i + 5]!;
  let tx = bx - ax;
  let tz = bz - az;
  const len = Math.hypot(tx, tz);
  if (len < 1e-6) {
    tx = 0;
    tz = -1;
  } else {
    tx /= len;
    tz /= len;
  }
  // Right of the downstream direction, as resolveSegmentAnchor has it.
  out[0] = ax + (bx - ax) * k - tz * lateral;
  out[1] = ay + (by - ay) * k;
  out[2] = az + (bz - az) * k + tx * lateral;
}
