/**
 * schemaErrors.ts — the precompiled level validator's errors, by segment and
 * field (#611 B): `/segments/3/physics/friction` lands on segment position 3,
 * field `physics.friction`, next to the control that set it.
 */
import type { LevelData } from '../../systems/map/MapSystem.types';
import type { LevelValidateModule } from './segmentFields';

/** Segment array position → field key (`physics.friction`; '' = the segment itself) → message. */
export type SegmentErrors = ReadonlyMap<number, ReadonlyMap<string, string>>;

const SEGMENT_PATH = /^\/segments\/(\d+)(?:\/(.*))?$/;

const EMPTY: SegmentErrors = new Map();

/** Validate `level` and sort its segment errors by field. The first error on a field wins. */
export function segmentFieldErrors(mod: LevelValidateModule, level: LevelData): SegmentErrors {
  if (mod.validate(level)) return EMPTY;
  const out = new Map<number, Map<string, string>>();
  for (const err of mod.validate.errors ?? []) {
    const m = SEGMENT_PATH.exec(err.instancePath);
    if (!m) continue;
    const position = Number(m[1]);
    const parts = m[2] ? m[2].split('/') : [];
    // A missing required child names itself in params, not in the path.
    const missing = err.keyword === 'required' ? err.params['missingProperty'] : undefined;
    if (typeof missing === 'string') parts.push(missing);
    const key = parts.join('.');
    const byField = out.get(position) ?? new Map<string, string>();
    if (!byField.has(key)) byField.set(key, err.message ?? 'is invalid');
    out.set(position, byField);
  }
  return out;
}
