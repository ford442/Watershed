/**
 * segmentPatch.ts — one schema-form edit as a pure function of the level
 * (#611 B). A field writes its own path and nothing else; every other field of
 * the segment and of the level is carried over as authored, so a campaign map
 * opened and exported is a byte-for-byte round trip of what nobody touched.
 */
import type { LevelData, LevelSegment } from '../../systems/map/MapSystem.types';

/** Legacy keys a field supersedes: writing `width` drops the old `waterWidth` (normalized at load). */
const SUPERSEDES: Readonly<Record<string, string>> = { width: 'waterWidth' };

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** `obj` with `path` set to `value`, or removed when `value` is undefined (empty parents go too). */
function writePath(obj: Json, path: readonly string[], value: unknown): Json {
  const [head, ...rest] = path;
  if (head === undefined) return obj;
  const next: Json = { ...obj };
  if (rest.length === 0) {
    if (value === undefined) delete next[head];
    else next[head] = value;
    return next;
  }
  const child = writePath(isObject(obj[head]) ? obj[head] : {}, rest, value);
  if (Object.keys(child).length === 0) delete next[head];
  else next[head] = child;
  return next;
}

/** The value at `path` in the segment as authored (undefined when absent). */
export function readSegmentValue(segment: LevelSegment, path: readonly string[]): unknown {
  let at: unknown = segment;
  for (const key of path) {
    if (!isObject(at)) return undefined;
    at = at[key];
  }
  return at;
}

/**
 * Set (or with `undefined`, remove) `path` on the segment at array position
 * `position`. Returns `level` itself when nothing changes, so the store records no step.
 */
export function setSegmentValue(level: LevelData, position: number, path: readonly string[], value: unknown): LevelData {
  const segment = level.segments[position];
  if (!segment || path.length === 0) return level;
  if (readSegmentValue(segment, path) === value) return level;
  let next = writePath(segment as unknown as Json, path, value);
  const legacy = path.length === 1 ? SUPERSEDES[path[0] ?? ''] : undefined;
  if (legacy) next = writePath(next, [legacy], undefined);
  const segments = level.segments.slice();
  segments[position] = next as unknown as LevelSegment;
  return { ...level, segments };
}
