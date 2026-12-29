/**
 * timelineOps.ts — the Workshop timeline's structural edits as pure functions
 * of the level (#611 B): move, insert, duplicate and delete a segment.
 *
 * A segment's place on the river is its array position: MapSystem gives
 * segment i the spline span [i/total, (i+1)/total], so a move carries the
 * segment's content (biome, hazards, flow, decorations) to another stretch of
 * the same path. Every reference to a segment index is renumbered with it —
 * `hazards[].segmentIndex`, `hydroEvents[].segmentIndex`, `safeZone.respawnAt`,
 * `spawns.checkpoints[].segment`, `lessons[].segment` — and the finish (`journeyComplete`) stays on
 * the last segment when it was there. Indices keep the level's own base (a
 * campaign map's negative pre-roll stays negative).
 *
 * Adding a segment extends the spline by one segment length along its end
 * tangent and deleting one trims it back, so the other segments keep their
 * length. Each op returns `level` itself when it cannot apply (out of range,
 * the schema's 50-segment cap, the last segment), so the store records no step.
 */
import type { LevelData, LevelSegment } from '../../systems/map/MapSystem.types';

/** level.schema.json: `segments.maxItems`. */
export const MAX_SEGMENTS = 50;

type Vec3 = [number, number, number];

const toVec = (p: number[] | undefined): Vec3 => [p?.[0] ?? 0, p?.[1] ?? 0, p?.[2] ?? 0];
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const round = (v: number): number => Math.round(v * 1000) / 1000;

/** How far one segment runs along the spline: the authored length, else the spline's mean. */
function segmentLength(level: LevelData): number {
  const authored = level.world.track.segmentLength;
  if (Number.isFinite(authored) && authored > 0) return authored;
  const pts = level.world.track.waypoints.map(toVec);
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1] as Vec3, pts[i] as Vec3);
  return Math.max(10, total / Math.max(1, level.segments.length));
}

/** The spline with `by` metres added past its end, along the last span's direction. */
export function extendTrack(waypoints: number[][], by: number): number[][] {
  const pts = waypoints.map(toVec);
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  if (!last || !prev) return waypoints;
  const span = dist(last, prev) || 1;
  const next = last.map((v, k) => round(v + ((v - (prev[k] ?? 0)) / span) * by));
  return [...waypoints, next];
}

/** The spline with `by` metres taken off its end (never below two points). */
export function trimTrack(waypoints: number[][], by: number): number[][] {
  const pts = waypoints.map(toVec);
  let left = by;
  while (left > 1e-6 && pts.length >= 2) {
    const last = pts[pts.length - 1] as Vec3;
    const prev = pts[pts.length - 2] as Vec3;
    const span = dist(last, prev);
    if (span > left) {
      const k = (span - left) / span;
      pts[pts.length - 1] = [0, 1, 2].map((i) => round(prev[i] + (last[i] - prev[i]) * k)) as Vec3;
      left = 0;
    } else if (pts.length > 2) {
      pts.pop();
      left -= span;
    } else {
      break;
    }
  }
  return pts;
}

/**
 * Rebuild the level around a new segment order. `order[i]` is the old array
 * position of the segment that ends up at position i, or `null` for a new
 * segment (`fresh` supplies it). Removed positions are the ones `order` omits.
 */
function reorder(level: LevelData, order: ReadonlyArray<number | null>, fresh: (newPos: number) => LevelSegment): LevelData {
  const old = level.segments;
  const base = old.length > 0 ? Math.min(...old.map((s) => s.index)) : 0;
  const finishWasLast = old.length > 0 && old[old.length - 1]?.journeyComplete === true;

  // Old index → new index, for every segment that survives.
  const remap = new Map<number, number>();
  order.forEach((from, to) => {
    const seg = from === null ? undefined : old[from];
    if (seg) remap.set(seg.index, base + to);
  });
  /** A reference to a removed segment falls back to the nearest surviving one upstream. */
  const follow = (index: number): number | undefined => {
    if (remap.has(index)) return remap.get(index);
    const upstream = [...remap.keys()].filter((i) => i < index).sort((a, b) => b - a)[0];
    return upstream !== undefined ? remap.get(upstream) : remap.get(Math.min(...remap.keys()));
  };

  const segments = order.map((from, to): LevelSegment => {
    const seg = from === null ? fresh(to) : { ...(old[from] as LevelSegment) };
    seg.index = base + to;
    if (seg.safeZone?.respawnAt !== undefined) {
      const respawnAt = follow(seg.safeZone.respawnAt);
      seg.safeZone = { ...seg.safeZone, ...(respawnAt !== undefined ? { respawnAt } : {}) };
    }
    if (finishWasLast && seg.journeyComplete) delete seg.journeyComplete;
    return seg;
  });
  if (finishWasLast && segments.length > 0) {
    segments[segments.length - 1] = { ...(segments[segments.length - 1] as LevelSegment), journeyComplete: true };
  }

  const out: LevelData = { ...level, segments };
  const retarget = <T extends { segmentIndex: number }>(list: T[] | undefined): T[] | undefined => {
    if (!Array.isArray(list)) return list;
    const kept = list.filter((e) => remap.has(e.segmentIndex)).map((e) => ({ ...e, segmentIndex: remap.get(e.segmentIndex) as number }));
    return kept.length > 0 ? kept : undefined;
  };
  const hazards = retarget(level.hazards);
  const hydroEvents = retarget(level.hydroEvents);
  if (hazards) out.hazards = hazards;
  else delete out.hazards;
  if (hydroEvents) out.hydroEvents = hydroEvents;
  else delete out.hydroEvents;
  // A lesson moves with the segment it is taught on, and goes when that segment does.
  if (Array.isArray(level.lessons)) {
    const lessons = level.lessons
      .filter((l) => remap.has(l.segment))
      .map((l) => ({ ...l, segment: remap.get(l.segment) as number }));
    if (lessons.length > 0) out.lessons = lessons;
    else delete out.lessons;
  }

  const checkpoints = level.spawns?.checkpoints;
  if (Array.isArray(checkpoints)) {
    const kept = checkpoints
      .filter((c) => remap.has(c.segment))
      .map((c) => ({ ...c, segment: remap.get(c.segment) as number }));
    const spawns = { ...level.spawns };
    if (kept.length > 0) spawns.checkpoints = kept;
    else delete spawns.checkpoints;
    out.spawns = spawns;
  }

  const delta = segments.length - old.length;
  if (delta !== 0) {
    const track = { ...level.world.track };
    track.totalSegments = Math.max(1, (track.totalSegments || old.length) + delta);
    const length = segmentLength(level);
    track.waypoints = delta > 0 ? extendTrack(track.waypoints, length * delta) : trimTrack(track.waypoints, length * -delta);
    out.world = { ...level.world, track };
  }
  return out;
}

const positions = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

/** Move the segment at array position `from` to position `to`. */
export function moveSegment(level: LevelData, from: number, to: number): LevelData {
  const n = level.segments.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return level;
  const order: number[] = positions(n);
  order.splice(from, 1);
  order.splice(to, 0, from);
  return reorder(level, order, () => ({ index: 0, difficulty: 0.3 }));
}

/** A plain new segment, in the style of the river's blank template. */
export function blankSegment(): LevelSegment {
  return { index: 0, type: 'normal', difficulty: 0.3, meanderStrength: 1.2, verticalBias: -0.5, forwardMomentum: 1, decorations: { trees: 10, grass: 20, rocks: 5 } };
}

/** Insert `segment` (default: a blank one) at array position `at`. */
export function insertSegment(level: LevelData, at: number, segment: LevelSegment = blankSegment()): LevelData {
  const n = level.segments.length;
  if (n >= MAX_SEGMENTS || at < 0 || at > n) return level;
  const order: Array<number | null> = positions(n);
  order.splice(at, 0, null);
  const { journeyComplete: _finish, ...copy } = segment;
  return reorder(level, order, () => structuredClone(copy));
}

/**
 * Copy the segment at `position` in after itself, hazard and water event
 * included (fresh ids). The copy is not the finish.
 */
export function duplicateSegment(level: LevelData, position: number): LevelData {
  const seg = level.segments[position];
  if (!seg || level.segments.length >= MAX_SEGMENTS) return level;
  const inserted = insertSegment(level, position + 1, { ...seg, ...(seg.name ? { name: `${seg.name} (copy)` } : {}) });
  if (inserted === level) return level;
  const source = inserted.segments[position]?.index;
  const copyIndex = inserted.segments[position + 1]?.index;
  if (source === undefined || copyIndex === undefined) return inserted;
  const out = { ...inserted };
  const taken = new Set([...(inserted.hazards ?? []), ...(inserted.hydroEvents ?? [])].map((e) => e.id));
  const freshId = (id: string): string => {
    let n = 2;
    while (taken.has(`${id}-${n}`)) n += 1;
    taken.add(`${id}-${n}`);
    return `${id}-${n}`;
  };
  const copies = <T extends { segmentIndex: number; id: string }>(list: T[] | undefined): T[] | undefined => {
    if (!list) return list;
    const added = list.filter((e) => e.segmentIndex === source).map((e) => ({ ...structuredClone(e), id: freshId(e.id), segmentIndex: copyIndex }));
    return added.length > 0 ? [...list, ...added] : list;
  };
  const hazards = copies(inserted.hazards);
  const hydroEvents = copies(inserted.hydroEvents);
  if (hazards) out.hazards = hazards;
  if (hydroEvents) out.hydroEvents = hydroEvents;
  return out;
}

/** Delete the segment at `position`, with its hazards and water events (never the last one left). */
export function removeSegment(level: LevelData, position: number): LevelData {
  const n = level.segments.length;
  if (n <= 1 || position < 0 || position >= n) return level;
  const order = positions(n).filter((p) => p !== position);
  return reorder(level, order, () => ({ index: 0, difficulty: 0.3 }));
}
