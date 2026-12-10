/**
 * HazardSection — the segment's set-piece hazard in the inspector (#610).
 *
 * One hazard per segment, like the hydro event: kind, the launch hours it is
 * live, what fires it, how long it warns and lasts, how far it reaches, the
 * water it releases and what it does to a player it reaches. An empty number
 * falls back to the runtime's default (shown as the placeholder); everything
 * the panel does not show (anchor along the segment, debris, arm distance, a
 * release's ramp, a load trigger's melt term) is kept as authored by
 * `applySegmentEdit`. The editor validator flags a telegraph under the 1.5 s
 * minimum (levelEditorValidator `HAZARD_TELEGRAPH_SHORT`).
 */
import React from 'react';
import type { EditorSegmentConfig } from '../editorSegments';
import {
  HAZARD_DEFAULT_ACTIVE_SECONDS,
  HAZARD_DEFAULT_RADIUS,
  HAZARD_DEFAULT_TELEGRAPH_SECONDS,
  HAZARD_KINDS,
  HAZARD_MIN_TELEGRAPH_SECONDS,
  type HazardTrigger,
} from '../../systems/hazards/hazardTypes';
import { Section } from './inspectorControls';
import type { UpdateField } from './HydroSection';

const KIND_LABELS: Record<(typeof HAZARD_KINDS)[number], string> = {
  logJam: 'Log jam (logs + held-back water)',
  iceBridge: 'Ice bridge (falling chunks)',
  damRelease: 'Dam release (gated surge)',
  flashFlood: 'Flash flood (storm surge)',
};

const TRIGGER_LABELS: Record<HazardTrigger['type'], string> = {
  proximity: 'Player within distance',
  stage: 'Water stage at the anchor',
  delay: 'Seconds after arming',
  load: 'Load (strain under the player, faster on a melt hour)',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '6px 10px',
  background: '#1a1a1a',
  border: '1px solid #333',
  borderRadius: '4px',
  color: '#fff',
  fontSize: '13px',
};
const labelStyle: React.CSSProperties = { display: 'block', fontSize: '12px', color: '#aaa', marginBottom: '4px' };

type NumberKey = {
  [K in keyof EditorSegmentConfig]-?: NonNullable<EditorSegmentConfig[K]> extends number ? K : never;
}[keyof EditorSegmentConfig];

/** A number that may be left empty: empty = the runtime default, shown as the placeholder. */
const OptionalNumber: React.FC<{
  label: string;
  field: NumberKey;
  segment: EditorSegmentConfig;
  updateField: UpdateField;
  placeholder: string;
  min?: number;
  max?: number;
  step?: number;
}> = ({ label, field, segment, updateField, placeholder, min, max, step = 1 }) => (
  <div style={{ marginBottom: '10px' }}>
    <label style={labelStyle} htmlFor={`ws-hz-${field}`}>{label}</label>
    <input
      id={`ws-hz-${field}`}
      type="number"
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      value={segment[field] ?? ''}
      onChange={(e) => {
        const v = e.target.value === '' ? undefined : Number(e.target.value);
        updateField(field, v !== undefined && Number.isFinite(v) ? v : undefined);
      }}
      style={inputStyle}
    />
  </div>
);

export const HazardSection: React.FC<{ localSegment: EditorSegmentConfig; updateField: UpdateField }> = ({
  localSegment,
  updateField,
}) => {
  const kind = localSegment.hazardKind || '';
  const trigger = localSegment.hazardTrigger ?? 'proximity';
  const common = { segment: localSegment, updateField };
  return (
    <Section title="Hazard">
      <div style={{ marginBottom: '10px' }}>
        <label style={labelStyle} htmlFor="ws-hz-kind">Kind</label>
        <select
          id="ws-hz-kind"
          value={kind}
          onChange={(e) => updateField('hazardKind', (e.target.value || '') as EditorSegmentConfig['hazardKind'])}
          style={inputStyle}
        >
          <option value="">None</option>
          {HAZARD_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </div>
      {kind ? (
        <>
          <div style={{ marginBottom: '10px' }}>
            <label style={labelStyle} htmlFor="ws-hz-hours">Live at launch hours (empty = always)</label>
            <input
              id="ws-hz-hours"
              type="text"
              placeholder="e.g. 17,18,19"
              value={localSegment.hazardHours || ''}
              onChange={(e) => updateField('hazardHours', e.target.value)}
              style={inputStyle}
            />
          </div>
          <div style={{ marginBottom: '10px' }}>
            <label style={labelStyle} htmlFor="ws-hz-trigger">Trigger</label>
            <select
              id="ws-hz-trigger"
              value={trigger}
              onChange={(e) => updateField('hazardTrigger', e.target.value as HazardTrigger['type'])}
              style={inputStyle}
            >
              {(Object.keys(TRIGGER_LABELS) as HazardTrigger['type'][]).map((t) => (
                <option key={t} value={t}>
                  {TRIGGER_LABELS[t]}
                </option>
              ))}
            </select>
          </div>
          {trigger !== 'delay' ? (
            <OptionalNumber {...common} label="Trigger distance (m)" field="hazardTriggerDistance" placeholder="120" min={1} max={300} />
          ) : null}
          {trigger === 'delay' || trigger === 'load' ? (
            <OptionalNumber
              {...common}
              label={trigger === 'load' ? 'Strain to give way (s under load)' : 'Delay after arming (s)'}
              field="hazardTriggerSeconds"
              placeholder={trigger === 'load' ? '1.5' : '3'}
              min={0}
              max={600}
              step={0.1}
            />
          ) : null}
          {trigger === 'stage' ? (
            <OptionalNumber {...common} label="Stage that fires it (m)" field="hazardTriggerAbove" placeholder="0.5" min={-5} max={10} step={0.05} />
          ) : null}
          <OptionalNumber
            {...common}
            label={`Telegraph (s, at least ${HAZARD_MIN_TELEGRAPH_SECONDS})`}
            field="hazardTelegraph"
            placeholder={String(HAZARD_DEFAULT_TELEGRAPH_SECONDS)}
            min={HAZARD_MIN_TELEGRAPH_SECONDS}
            max={30}
            step={0.5}
          />
          <OptionalNumber {...common} label="Active (s)" field="hazardActive" placeholder={String(HAZARD_DEFAULT_ACTIVE_SECONDS)} min={0.5} max={120} step={0.5} />
          <OptionalNumber {...common} label="Reach radius (m)" field="hazardRadius" placeholder={String(HAZARD_DEFAULT_RADIUS)} min={1} max={80} />
          <OptionalNumber {...common} label="Release discharge (m³/s, empty = none)" field="hazardReleaseDischarge" placeholder="none" min={0} max={400} step={5} />
          {localSegment.hazardReleaseDischarge ? (
            <OptionalNumber {...common} label="Release stage (m)" field="hazardReleaseStage" placeholder="0.5" min={0} max={10} step={0.1} />
          ) : null}
          <OptionalNumber {...common} label="Wetness on hit (0–1)" field="hazardWetness" placeholder="0" min={0} max={1} step={0.05} />
          <OptionalNumber {...common} label="Chill on hit (0–1)" field="hazardChill" placeholder="0" min={0} max={1} step={0.05} />
        </>
      ) : null}
    </Section>
  );
};
