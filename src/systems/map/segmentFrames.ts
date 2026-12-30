/**
 * segmentFrames — live geometry of the active treadmill segments, in world space.
 *
 * The treadmill descends: every map's centreline drops tens of metres per
 * segment (meander's waterfall sits ~900 m below the spawn at the default
 * seed), and `?seed=` moves every segment in all three axes. Anything authored
 * as an absolute world coordinate — an OOB `y < -80` clip, a `safeZone`
 * y-range, a cache waypoint's `[x, y, z]` — is therefore wrong a few segments
 * in, and differently wrong per seed.
 *
 * This module is the single place that turns segment-relative authoring into
 * world space, against the path the player is actually standing on:
 *
 *   - `resolveSegmentEnvelope` — vertical OOB bounds for the segment under the
 *     player. An authored `safeZone` is relative to that segment's centreline
 *     (`yMin` below its lowest point, `yMax` above its highest — or its
 *     upstream neighbour's, whichever is higher); segments
 *     without one get the global fallback margins, anchored the same way.
 *   - `resolveRaftEnvelope` — the raft's envelope: depth below the surface it
 *     floats on rather than a centreline y margin, so a raft drifting a wide
 *     pond is never wiped by the runner's canyon envelope.
 *   - `resolveSegmentAnchor` — a waypoint placed at a path parameter `t` with a
 *     lateral offset, rather than at a guessed world position.
 *
 * TrackManager publishes the active set on every pool change. Readers poll it
 * (per frame, 10 Hz) — no Zustand writes.
 */

import type { SafeZoneConfig } from './MapSystem.types';
import { NO_SET_PIECE, type SetPiece } from './setPiece';
import { buildShelfTrigger, shelfPathT, type ShelfPath, type ShelfTrigger } from './shelfTrigger';
import { defineRunState } from '../../sim/core/runScope';

type Vec3Tuple = readonly [number, number, number];

/** Centreline samples kept per segment (t = 0, 1/N, …, 1). */
export const FRAME_SAMPLES = 32;

/** A segment's centreline z at t = 0 / t = 1 (downstream is −z, so zStart > zEnd). */
export interface ZSpan {
  zStart: number;
  zEnd: number;
}

export interface SegmentFrame extends ZSpan {
  index: number;
  /** Centreline y range over the whole segment. */
  pathYMin: number;
  pathYMax: number;
  /** Centreline samples, evenly spaced in t. */
  samples: ReadonlyArray<Vec3Tuple>;
  /** Authored envelope, segment-relative (see SafeZoneConfig). */
  safeZone?: SafeZoneConfig;
  /**
   * Where an authored gap's take-off is, as path t (0 = segment start): an
   * `openFloor` segment's lip, or a `launchShelf` rock. The auto-jump assist
   * (#558 D.1) jumps there. Absent on a segment with no authored gap.
   */
  gapT?: number;
  /** What the segment is as a set-piece (#681). */
  setPiece?: Readonly<SetPiece>;
  /** The launch shelf's trigger box, on a segment that authors one. */
  shelf?: ShelfTrigger;
}

/** The take-off t of a segment's authored gap, or null (see SegmentFrame.gapT). */
export function authoredGapT(
  config: { openFloor?: boolean | undefined; launchShelf?: Parameters<typeof shelfPathT>[0] | undefined } | null | undefined,
  pathLength = 100,
): number | null {
  if (!config) return null;
  if (config.launchShelf) return shelfPathT(config.launchShelf, pathLength);
  if (config.openFloor) return 0;
  return null;
}

/** Anything with a Catmull-Rom style `getPoint(t)` — THREE.Curve satisfies it. */
export interface CurveLike {
  getPoint(t: number): { x: number; y: number; z: number };
}

export function buildSegmentFrame(
  index: number,
  curve: CurveLike,
  safeZone?: SafeZoneConfig | null,
  gapT?: number | null,
  setPiece?: Readonly<SetPiece>,
): SegmentFrame {
  const samples: Vec3Tuple[] = [];
  let pathYMin = Infinity;
  let pathYMax = -Infinity;
  for (let i = 0; i <= FRAME_SAMPLES; i += 1) {
    const p = curve.getPoint(i / FRAME_SAMPLES);
    samples.push([p.x, p.y, p.z]);
    pathYMin = Math.min(pathYMin, p.y);
    pathYMax = Math.max(pathYMax, p.y);
  }
  return {
    index,
    zStart: samples[0][2],
    zEnd: samples[samples.length - 1][2],
    pathYMin,
    pathYMax,
    samples,
    ...(safeZone ? { safeZone } : {}),
    ...(gapT !== null && gapT !== undefined ? { gapT } : {}),
    ...(setPiece ? { setPiece } : {}),
  };
}

/** What a mounted segment's frame is built from (`SegmentData` has all of it). */
export interface FrameSegment {
  id: number;
  segmentPath: ShelfPath;
  width: number;
  waterWidth: number;
  wallProfile: { id: string; canyonWidth: number };
  setPiece: Readonly<SetPiece>;
}

/** A mounted segment's frame, with its authored envelope and gap, its set-piece and its shelf. */
export function segmentFrameOf(
  segment: FrameSegment,
  config: Parameters<typeof authoredGapT>[0] & { safeZone?: SafeZoneConfig | undefined },
): SegmentFrame {
  const { segmentPath, setPiece, wallProfile } = segment;
  const gapT = authoredGapT(config, config?.launchShelf ? segmentPath.getLength() : undefined);
  const frame = buildSegmentFrame(segment.id, segmentPath, config?.safeZone, gapT, setPiece);
  if (setPiece.launchShelf) {
    // The width the segment's rocks are placed in (segmentWorld / TrackSegment).
    const canyonWidth = wallProfile.id === 'slotCanyon' ? wallProfile.canyonWidth : segment.width;
    frame.shelf = buildShelfTrigger(setPiece.launchShelf, segmentPath, canyonWidth, segment.waterWidth);
  }
  return frame;
}

/**
 * The one "which segment is at z" rule (#503 A): the index of the span that
 * contains `at.z`; otherwise the nearest one by z distance; -1 only when
 * `spans` is empty. ChunkManager (segment entry, biome detection) and the frame
 * readers below both resolve through it.
 *
 * It takes the position, not its z: a non-integer double passed to a call V8
 * does not inline is boxed into a fresh HeapNumber, and the per-step readers
 * (runner step, SimCoreTick) would pay one per call (#521 D).
 */
export function indexOfSpanAt(spans: ArrayLike<ZSpan>, at: { readonly z: number }): number {
  const z = at.z;
  let nearest = -1;
  let nearestDistance = Infinity;
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    const hi = Math.max(span.zStart, span.zEnd);
    const lo = Math.min(span.zStart, span.zEnd);
    if (z <= hi && z >= lo) return i;
    const distance = z > hi ? z - hi : lo - z;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = i;
    }
  }
  return nearest;
}

/** One z, written in place (a double field, so no box per write). */
// run-state: scratch — written before every read, inside one call
const zProbe = { z: 0.5 };

/** `indexOfSpanAt` for a bare z. */
export function indexOfSpanAtZ(spans: ArrayLike<ZSpan>, z: number): number {
  zProbe.z = z;
  return indexOfSpanAt(spans, zProbe);
}

/** True when `z` lies inside `span` (ends inclusive). */
export function spanContainsZ(span: ZSpan, z: number): boolean {
  return z <= Math.max(span.zStart, span.zEnd) && z >= Math.min(span.zStart, span.zEnd);
}

/**
 * The frame whose z span contains `z`; otherwise the nearest one by z. Only
 * null when there are no frames at all.
 */
export function findSegmentFrameAtZ(
  frames: ReadonlyArray<SegmentFrame>,
  z: number,
): SegmentFrame | null {
  const index = indexOfSpanAtZ(frames, z);
  return index < 0 ? null : frames[index];
}

/** `findSegmentFrameAtZ` at a position (no boxed z; the per-step readers). */
export function findSegmentFrameAt(
  frames: ReadonlyArray<SegmentFrame>,
  at: { readonly z: number },
): SegmentFrame | null {
  const index = indexOfSpanAt(frames, at);
  return index < 0 ? null : frames[index];
}

export interface VerticalBounds {
  yMin: number;
  yMax: number;
}

export interface SegmentEnvelope extends VerticalBounds {
  /** Segment the envelope was resolved against; null when no frame is live. */
  segmentIndex: number | null;
  /** True when the segment authors a `safeZone` (not the global fallback). */
  authored: boolean;
  /** Authored respawn segment for an OOB on this segment. */
  respawnAt?: number | undefined;
}

/**
 * World-space vertical bounds for a player at `pos`.
 *
 * `fallback` is the global margin pair (runner `POSITION_SANE`). With a live
 * frame it is applied relative to the centreline like an authored safeZone;
 * with no frames (boot, before the pool exists) it is used as absolute world y,
 * which is where the player spawns anyway.
 */
export function resolveSegmentEnvelope(
  frames: ReadonlyArray<SegmentFrame>,
  pos: { z: number },
  fallback: VerticalBounds,
): SegmentEnvelope {
  const out = resolveSegmentEnvelopeInto(
    { yMin: 0, yMax: 0, segmentIndex: null, authored: false },
    frames,
    pos,
    fallback,
  );
  if (out.respawnAt === undefined) delete out.respawnAt;
  return out;
}

/**
 * `resolveSegmentEnvelope` into `out` (no allocation): the per-step readers
 * (the runner step, SimCoreTick) reuse one envelope. `out.respawnAt` is
 * `undefined` when the zone authors none.
 */
export function resolveSegmentEnvelopeInto(
  out: SegmentEnvelope,
  frames: ReadonlyArray<SegmentFrame>,
  pos: { z: number },
  fallback: VerticalBounds,
): SegmentEnvelope {
  const frame = findSegmentFrameAt(frames, pos);
  if (!frame) {
    out.yMin = fallback.yMin;
    out.yMax = fallback.yMax;
    out.segmentIndex = null;
    out.authored = false;
    out.respawnAt = undefined;
    return out;
  }
  const zone = frame.safeZone;
  const margins = zone ?? fallback;
  // The ceiling also clears the upstream neighbour's top: a runner launched off
  // a waterfall lip carries forward momentum and crosses into the next
  // segment's (short) z span while still up at lip height.
  let upstreamYMax = -Infinity;
  for (let i = 0; i < frames.length; i += 1) {
    if (frames[i].index === frame.index - 1) {
      upstreamYMax = frames[i].pathYMax;
      break;
    }
  }
  const ceiling = Math.max(frame.pathYMax, upstreamYMax);
  out.yMin = frame.pathYMin + margins.yMin;
  out.yMax = ceiling + margins.yMax;
  out.segmentIndex = frame.index;
  out.authored = Boolean(zone);
  out.respawnAt = zone?.respawnAt;
  return out;
}

/**
 * Raft envelope margins. A raft's floor is measured from *the water it floats
 * on* — this far under it is through the bed or swept under a ledge — not from
 * a y band authored for a runner on the canyon floor. The ceiling is the
 * segment's (a raft off a waterfall lip is up at lip height).
 */
export const RAFT_ENVELOPE = { depthBelowSurface: 8 } as const;

/**
 * World-space bounds for a raft at `pos`. `waterLevel` is the staged surface
 * over it (vehicleWaterDatum.ts); with none (off the sheet, before the first
 * force frame) the segment envelope stands.
 */
export function resolveRaftEnvelope(
  frames: ReadonlyArray<SegmentFrame>,
  pos: { z: number },
  fallback: VerticalBounds,
  waterLevel: number | null,
): SegmentEnvelope {
  const segment = resolveSegmentEnvelope(frames, pos, fallback);
  if (waterLevel === null || !Number.isFinite(waterLevel)) return segment;
  // Never tighter than the segment's: a tight runner `safeZone` (a splash
  // pool's floor) must not wipe a raft that is merely floating over it.
  return {
    ...segment,
    yMin: Math.min(segment.yMin, waterLevel - RAFT_ENVELOPE.depthBelowSurface),
    yMax: Math.max(segment.yMax, waterLevel + fallback.yMax),
  };
}

/**
 * A waypoint placed on a segment rather than at a world coordinate.
 *
 * `lateral` is metres to the right of the downstream direction (negative =
 * left bank), measured horizontally; `rise` lifts the marker above the
 * centreline. Resolved against the live segment, so it follows `?seed=`.
 */
export interface SegmentAnchor {
  /** Path parameter along the segment, 0–1. */
  t: number;
  lateral: number;
  rise?: number;
}

export function resolveSegmentAnchor(
  frame: SegmentFrame,
  anchor: SegmentAnchor,
): [number, number, number] {
  const { samples } = frame;
  const t = Math.min(1, Math.max(0, anchor.t));
  const f = t * (samples.length - 1);
  const i = Math.min(samples.length - 2, Math.floor(f));
  const k = f - i;
  const a = samples[i];
  const b = samples[i + 1];
  const x = a[0] + (b[0] - a[0]) * k;
  const y = a[1] + (b[1] - a[1]) * k;
  const z = a[2] + (b[2] - a[2]) * k;

  // Horizontal right vector = tangent × up. A waterfall's tangent is nearly
  // vertical; its horizontal part still points downstream, so normalise that.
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
  const rightX = -tz;
  const rightZ = tx;

  return [x + rightX * anchor.lateral, y + (anchor.rise ?? 0), z + rightZ * anchor.lateral];
}

// ---------------------------------------------------------------------------
// Active-set registry (published by TrackManager)
// ---------------------------------------------------------------------------

/** The run's live frames (#593 C.1): each run publishes and reads its own treadmill. */
const frameRegistry = defineRunState('segment-frames', () => ({
  frames: [] as SegmentFrame[],
  version: 0,
  listeners: new Set<() => void>(),
}));

export function publishSegmentFrames(frames: SegmentFrame[]): void {
  const reg = frameRegistry();
  reg.frames = frames;
  reg.version += 1;
  for (const listener of reg.listeners) listener();
}

export function clearSegmentFrames(): void {
  publishSegmentFrames([]);
}

export function getSegmentFrames(): ReadonlyArray<SegmentFrame> {
  return frameRegistry().frames;
}

export function getSegmentFrame(index: number): SegmentFrame | null {
  return frameRegistry().frames.find((frame) => frame.index === index) ?? null;
}

/** Segment `index`'s set-piece while it is on the treadmill. Allocates nothing. */
export function getSetPiece(index: number): Readonly<SetPiece> {
  const { frames } = frameRegistry();
  for (let i = 0; i < frames.length; i += 1) {
    if (frames[i]!.index === index) return frames[i]!.setPiece ?? NO_SET_PIECE;
  }
  return NO_SET_PIECE;
}

/** Segment `index`'s launch shelf while it is on the treadmill, else null. Allocates nothing. */
export function getShelfTrigger(index: number): ShelfTrigger | null {
  const { frames } = frameRegistry();
  for (let i = 0; i < frames.length; i += 1) {
    if (frames[i]!.index === index) return frames[i]!.shelf ?? null;
  }
  return null;
}

/** Bumps on every publish — `useSyncExternalStore` snapshot. */
export function getSegmentFramesVersion(): number {
  return frameRegistry().version;
}

export function subscribeSegmentFrames(listener: () => void): () => void {
  const { listeners } = frameRegistry();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
