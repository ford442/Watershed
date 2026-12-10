/**
 * HydroSection — the segment's SWE source term (an authored `hydroEvents[]`
 * entry anchored here), one per segment like the hazard. Hand-written, like
 * HazardSection: both live in the level's own arrays rather than on the
 * segment, so the schema form (schemaForm/) does not reach them, and the
 * timeline renumbers their `segmentIndex` when segments move.
 */
import React from 'react';
import type { EditorSegmentConfig } from '../editorSegments';
import { Section } from './inspectorControls';

export type UpdateField = <K extends keyof EditorSegmentConfig>(field: K, value: EditorSegmentConfig[K]) => void;

const HYDRO_KINDS: ReadonlyArray<readonly [NonNullable<EditorSegmentConfig['hydroKind']>, string]> = [
  ['inflowPulse', 'Inflow pulse'],
  ['vortex', 'Vortex sink'],
  ['braid', 'Braid / dry tongue'],
  ['roughness', 'Slush roughness'],
  ['surge', 'Surge front'],
];

const optionalNumber = (raw: string): number | undefined => {
  if (raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
};

export const HydroSection: React.FC<{ localSegment: EditorSegmentConfig; updateField: UpdateField }> = ({
  localSegment,
  updateField,
}) => (
  <Section title="Water event">
    <div className="ws-field">
      <label className="ws-field-label" htmlFor="ws-hydro-kind">
        Hydro event
      </label>
      <select
        id="ws-hydro-kind"
        className="ws-field-input"
        value={localSegment.hydroKind || ''}
        onChange={(e) => updateField('hydroKind', (e.target.value || '') as EditorSegmentConfig['hydroKind'])}
      >
        <option value="">None</option>
        {HYDRO_KINDS.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
    {localSegment.hydroKind ? (
      <>
        <div className="ws-field">
          <label className="ws-field-label" htmlFor="ws-hydro-hours">
            Launch hours (e.g. 14 or 14,15)
          </label>
          <input
            id="ws-hydro-hours"
            type="text"
            className="ws-field-input"
            value={localSegment.hydroHours || ''}
            onChange={(e) => updateField('hydroHours', e.target.value)}
          />
        </div>
        <div className="ws-field">
          <label className="ws-field-label" htmlFor="ws-hydro-radius">
            Radius (m)
          </label>
          <input
            id="ws-hydro-radius"
            type="number"
            className="ws-field-input"
            min={0.5}
            max={80}
            step={0.5}
            value={localSegment.hydroRadius ?? ''}
            onChange={(e) => updateField('hydroRadius', optionalNumber(e.target.value))}
          />
        </div>
        <div className="ws-field">
          <label className="ws-field-label" htmlFor="ws-hydro-strength">
            Strength
          </label>
          <input
            id="ws-hydro-strength"
            type="number"
            className="ws-field-input"
            min={0}
            max={200}
            step={0.1}
            value={localSegment.hydroStrength ?? ''}
            onChange={(e) => updateField('hydroStrength', optionalNumber(e.target.value))}
          />
        </div>
      </>
    ) : null}
  </Section>
);
