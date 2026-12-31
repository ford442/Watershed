/**
 * benchFlight.ts — where a pose's camera is at a moment of its flight (#683 A). Pure: segment
 * frames and seconds in, a view out.
 */
import type { SegmentFrame } from '../systems/map/segmentFrames';
import { BENCH_SPEED, type BenchPose } from './benchPlan';

type Point = [x: number, y: number, z: number];

export interface BenchView {
  eye: Point;
  target: Point;
  /** On the centreline under the eye: where the body rides, and its velocity there, m/s. */
  body: Point;
  velocity: Point;
}

/** How far along the river the camera looks, m. */
const LOOK_AHEAD = 24;
/** The target sits this far under the eye's height over the river: the water, not the sky. */
const LOOK_DROP = 1.4;

/** The centreline from `frame` on (or back), as one polyline. */
function polyline(frames: readonly SegmentFrame[]): Point[] {
  const points: Point[] = [];
  for (const frame of [...frames].sort((a, b) => a.index - b.index)) {
    // Neighbours share their joint: keep it once.
    for (const [i, s] of frame.samples.entries()) if (i > 0 || points.length === 0) points.push([s[0], s[1], s[2]]);
  }
  return points;
}

/** The point `metres` along `line` from its start (clamped to its ends). */
function along(line: readonly Point[], metres: number): Point {
  let left = Math.max(0, metres);
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1] as Point;
    const b = line[i] as Point;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (left <= length && length > 0) {
      const k = left / length;
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    }
    left -= length;
  }
  return line[line.length - 1] ?? [0, 0, 0];
}

function lengthOf(line: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1] as Point;
    const b = line[i] as Point;
    total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return total;
}

/** Metres flown after `seconds`: out for `legSec`, back for as long, and so on. */
export function flownMetres(seconds: number, legSec: number): { metres: number; direction: 1 | -1 } {
  const phase = seconds % (2 * legSec);
  return phase < legSec
    ? { metres: phase * BENCH_SPEED, direction: 1 }
    : { metres: (2 * legSec - phase) * BENCH_SPEED, direction: -1 };
}

/**
 * The flight over the live `frames`: `view(seconds)`. Null until the pose's segment is among them.
 */
export function createFlight(
  pose: Pick<BenchPose, 'fromT' | 'eye' | 'look'>,
  segment: number,
  frames: readonly SegmentFrame[],
  legSec: number,
): ((seconds: number) => BenchView) | null {
  const here = frames.find((f) => f.index === segment);
  if (!here) return null;
  const line = polyline(frames);
  const upstream = lengthOf(polyline(frames.filter((f) => f.index < segment)));
  const start = upstream + lengthOf(polyline([here])) * pose.fromT;
  const look = pose.look === 'downstream' ? LOOK_AHEAD : -LOOK_AHEAD;
  return (seconds) => {
    const { metres, direction } = flownMetres(seconds, legSec);
    const at = start + metres;
    const body = along(line, at);
    const next = along(line, at + 1);
    const target = along(line, at + look);
    return {
      eye: [body[0], body[1] + pose.eye, body[2]],
      target: [target[0], target[1] + pose.eye - LOOK_DROP, target[2]],
      body,
      velocity: [
        (next[0] - body[0]) * BENCH_SPEED * direction,
        (next[1] - body[1]) * BENCH_SPEED * direction,
        (next[2] - body[2]) * BENCH_SPEED * direction,
      ],
    };
  };
}
