/**
 * SegmentInspector — the selected segment's properties (#611 B).
 *
 * The segment's own fields are a form generated from level.schema.json
 * (schemaForm/): every edit writes one path of the `LevelData` through the
 * Workshop store (one undo step per field gesture), and the precompiled
 * validator's message for that path shows beside its control. The segment's
 * water event and hazard live in the level's own arrays, so they keep their
 * hand-written sections (HydroSection, HazardSection) over the editor row.
 */
import React, { useCallback, useEffect, useState } from 'react';
import type { EditorSegmentConfig } from './editorSegments';
import type { EditorValidationError } from './levelEditorValidator';
import type { LevelData } from '../systems/map/MapSystem.types';
import { HazardSection } from './inspector/HazardSection';
import { HydroSection } from './inspector/HydroSection';
import { PropPacks } from './inspector/PropPacks';
import { SchemaSegmentForm } from './schemaForm/SchemaSegmentForm';
import { useSchemaForm } from './schemaForm/useSchemaForm';

interface SegmentInspectorProps {
  level: LevelData;
  /** The selected segment's editor row (water event, hazard); null when nothing is selected. */
  segment: EditorSegmentConfig | null;
  /** A water-event / hazard edit, as a whole editor row. */
  onChange: (segment: EditorSegmentConfig) => void;
  /** A schema-form edit: one path of the segment at array position `position` (`undefined` removes it). */
  onFieldChange: (position: number, path: readonly string[], value: unknown) => void;
  onSelectSegment: (index: number) => void;
  errors?: EditorValidationError[];
}

export const SegmentInspector: React.FC<SegmentInspectorProps> = ({
  level,
  segment,
  onChange,
  onFieldChange,
  onSelectSegment,
  errors = [],
}) => {
  const [localSegment, setLocalSegment] = useState<EditorSegmentConfig | null>(segment);
  const [hasChanges, setHasChanges] = useState(false);
  const form = useSchemaForm(level);

  useEffect(() => {
    setLocalSegment(segment);
    setHasChanges(false);
  }, [segment]);

  // The row sections type into local state and land 100 ms later (one store write per pause).
  useEffect(() => {
    if (!localSegment || !hasChanges) return;
    const timer = setTimeout(() => {
      onChange(localSegment);
      setHasChanges(false);
    }, 100);
    return () => clearTimeout(timer);
  }, [localSegment, hasChanges, onChange]);

  const updateField = useCallback(
    <K extends keyof EditorSegmentConfig>(field: K, value: EditorSegmentConfig[K]) => {
      setLocalSegment((current) => (current ? { ...current, [field]: value } : current));
      setHasChanges(true);
    },
    [],
  );

  const position = segment ? level.segments.findIndex((s) => s.index === segment.index) : -1;
  const authored = position >= 0 ? level.segments[position] : undefined;
  if (!segment || !localSegment || !authored) {
    return (
      <div className="ws-inspector ws-inspector--empty">
        <p>Select a segment on the timeline to edit it.</p>
      </div>
    );
  }

  const hasEditorErrors = errors.some((e) => e.field?.includes(`segments[${segment.index}]`));
  const setField = (path: readonly string[], value: unknown) => onFieldChange(position, path, value);

  return (
    <div className="ws-inspector" aria-label="Segment inspector" role="region">
      <div className="ws-inspector-head">
        <label className="ws-sr-only" htmlFor="ws-inspector-segment">
          Segment
        </label>
        <select
          id="ws-inspector-segment"
          className="ws-field-input"
          value={segment.index}
          onChange={(e) => onSelectSegment(Number.parseInt(e.target.value, 10))}
        >
          {level.segments.map((s, i) => (
            <option key={s.index} value={s.index}>
              {`Segment ${i + 1}${s.name ? ` · ${s.name}` : ''}`}
            </option>
          ))}
        </select>
        {(hasEditorErrors || (form.errors?.get(position)?.size ?? 0) > 0) && (
          <span className="ws-inspector-flag" role="img" aria-label="This segment has validation errors">
            ⚠
          </span>
        )}
      </div>

      {form.groups ? (
        <SchemaSegmentForm
          segment={authored}
          groups={form.groups}
          errors={form.errors?.get(position)}
          onChange={setField}
          extras={{ decorations: <PropPacks onApply={(decorations) => setField(['decorations'], decorations)} /> }}
        />
      ) : (
        <p className="ws-note" role="status">
          Loading the segment form…
        </p>
      )}

      <HydroSection localSegment={localSegment} updateField={updateField} />
      <HazardSection localSegment={localSegment} updateField={updateField} />
    </div>
  );
};
