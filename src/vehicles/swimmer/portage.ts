/**
 * portage.ts — an authored carry around a segment (#624 A), as the swimmer system reads it.
 *
 * A segment's `portage { startT, endT, seconds, side }` (level.schema.json) is offered when the
 * raft comes within OFFER_DISTANCE of the carry's start, upstream of it. Accepting (the jump key)
 * puts the vehicle mode in `portage`: the raft is carried along the bank from startT to endT,
 * on the segment's own centreline frame, in exactly `seconds` — a known time cost, the same for
 * every pilot and every hour. It is put back on the water at endT.
 *
 * Pure apart from reading the live segment frames; no allocation per step.
 */
import type { LevelData } from '../../systems/map/MapSystem.types';
import type { SegmentFrame } from '../../systems/map/segmentFrames';
import type { Vec3Like } from '../../physics/rapierTypes';

export interface PortageSpan {
  segmentIndex: number;
  startT: number;
  endT: number;
  seconds: number;
  side: -1 | 1;
}

export const PORTAGE = {
  /** The carry is offered within this distance of its start (m, horizontal)… */
  OFFER_DISTANCE: 30,
  /** …until the raft is this far past it (m downstream). */
  OFFER_PAST: 4,
  /** The bank path's offset from the centreline (m, toward `side`). */
  BANK_OFFSET: 3,
  /** Carried this high above the centreline (m). */
  CARRY_LIFT: 1.2,
  /** Put back on the water this high above it (m): it settles. */
  SET_DOWN_LIFT: 0.6,
} as const;

/** The map's portages, in segment order (a valid span only: endT > startT, seconds > 0). */
export function portageSpans(level: Pick<LevelData, 'segments'>): PortageSpan[] {
  const out: PortageSpan[] = [];
  for (const seg of level.segments) {
    const p = seg.portage;
    if (!p || !(p.endT > p.startT) || !(p.seconds > 0)) continue;
    out.push({
      segmentIndex: seg.index,
      startT: Math.max(0, Math.min(1, p.startT)),
      endT: Math.max(0, Math.min(1, p.endT)),
      seconds: p.seconds,
      side: p.side === -1 ? -1 : 1,
    });
  }
  return out.sort((a, b) => a.segmentIndex - b.segmentIndex);
}

/**
 * The point at path `t` on `frame`, `lateral` m to the right of the centreline (downstream
 * facing), into `out`. resolveSegmentAnchor's maths, without its tuple.
 */
export function framePointInto(frame: SegmentFrame, t: number, lateral: number, out: Vec3Like): Vec3Like {
  const { samples } = frame;
  const tt = Math.min(1, Math.max(0, t));
  const f = tt * (samples.length - 1);
  const i = Math.min(samples.length - 2, Math.floor(f));
  const k = f - i;
  const a = samples[i];
  const b = samples[i + 1];
  out.x = a[0] + (b[0] - a[0]) * k;
  out.y = a[1] + (b[1] - a[1]) * k;
  out.z = a[2] + (b[2] - a[2]) * k;
  let tx = b[0] - a[0];
  let tz = b[2] - a[2];
  const len = Math.hypot(tx, tz);
  if (len < 1e-6) {
    tx = 0;
    tz = -1;
  } else {
    tx /= len;
    tz /= len;
  }
  // Right of a downstream-facing tangent (tx, tz): (−tz, tx).
  out.x += -tz * lateral;
  out.z += tx * lateral;
  return out;
}

/** The span on offer to a raft at `pos`, or null. `frameOf` is the live segment frames' lookup. */
export function portageOnOffer(
  spans: readonly PortageSpan[],
  pos: Vec3Like,
  frameOf: (index: number) => SegmentFrame | null,
  scratch: Vec3Like,
): PortageSpan | null {
  for (const span of spans) {
    const frame = frameOf(span.segmentIndex);
    if (!frame) continue;
    framePointInto(frame, span.startT, 0, scratch);
    const sx = scratch.x;
    const sz = scratch.z;
    const dx = pos.x - sx;
    const dz = pos.z - sz;
    if (dx * dx + dz * dz > PORTAGE.OFFER_DISTANCE * PORTAGE.OFFER_DISTANCE) continue;
    // Past the start by more than OFFER_PAST along the river there, and the chance is gone.
    framePointInto(frame, Math.min(1, span.startT + 0.02), 0, scratch);
    const tx = scratch.x - sx;
    const tz = scratch.z - sz;
    const tl = Math.hypot(tx, tz);
    const along = tl > 1e-6 ? (dx * tx + dz * tz) / tl : -dz;
    if (along > PORTAGE.OFFER_PAST) continue;
    return span;
  }
  return null;
}

/** Where the carry has the raft `progress` (0–1) of the way along `span`, into `out`. */
export function carryPointInto(frame: SegmentFrame, span: PortageSpan, progress: number, out: Vec3Like): Vec3Like {
  const p = Math.min(1, Math.max(0, progress));
  const t = span.startT + (span.endT - span.startT) * p;
  // Up onto the bank and back down: the offset swells mid-carry.
  const bank = Math.sin(Math.PI * p) * PORTAGE.BANK_OFFSET * span.side;
  framePointInto(frame, t, bank, out);
  out.y += p >= 1 ? PORTAGE.SET_DOWN_LIFT : PORTAGE.CARRY_LIFT;
  return out;
}
