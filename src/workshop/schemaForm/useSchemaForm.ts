/**
 * useSchemaForm — the segment form's groups and the level's field errors, once
 * the precompiled validator's lazy chunk is in (#611 B). Until then both are
 * null and the inspector shows a loading line; every later level re-validates
 * (the compiled validator is sub-millisecond on a 50-segment river).
 */
import { useEffect, useMemo, useState } from 'react';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { loadLevelValidate, loadSegmentGroups, type FieldGroup, type LevelValidateModule } from './segmentFields';
import { segmentFieldErrors, type SegmentErrors } from './schemaErrors';

export interface SchemaForm {
  groups: FieldGroup[] | null;
  errors: SegmentErrors | null;
}

export function useSchemaForm(level: LevelData | null): SchemaForm {
  const [groups, setGroups] = useState<FieldGroup[] | null>(null);
  const [mod, setMod] = useState<LevelValidateModule | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([loadSegmentGroups(), loadLevelValidate()]).then(([g, m]) => {
      if (!live) return;
      setGroups(g);
      setMod(m);
    });
    return () => {
      live = false;
    };
  }, []);
  const errors = useMemo(() => (mod && level ? segmentFieldErrors(mod, level) : null), [mod, level]);
  return { groups, errors };
}
