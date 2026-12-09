import React from 'react';
import type { EditorSegmentConfig } from '../editorSegments';
import { NumberInput, Section, SliderInput } from './inspectorControls';
import { BIOME_TYPES, SEGMENT_TYPES } from './segmentOptions';

export type UpdateField = <K extends keyof EditorSegmentConfig>(field: K, value: EditorSegmentConfig[K]) => void;

export const BasicPropertiesSection: React.FC<{ localSegment: EditorSegmentConfig; updateField: UpdateField }> = ({
  localSegment,
  updateField,
}) => (
    <Section title="Basic Properties" defaultOpen>
      {/* Type selector */}
      <div style={{ marginBottom: '12px' }}>
        <label style={{ display: 'block', fontSize: '12px', color: '#aaa', marginBottom: '4px' }}>
          Segment Type
        </label>
        <select
          value={localSegment.type || 'normal'}
          onChange={(e) => updateField('type', e.target.value as EditorSegmentConfig['type'])}
          style={{
            width: '100%',
            padding: '6px 10px',
            background: '#1a1a1a',
            border: '1px solid #333',
            borderRadius: '4px',
            color: '#fff',
            fontSize: '13px',
          }}
        >
          {SEGMENT_TYPES.map(t => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </select>
        <p style={{ fontSize: '11px', color: '#666', margin: '4px 0 0' }}>
          {SEGMENT_TYPES.find(t => t.value === localSegment.type)?.description}
        </p>
      </div>

      {/* Biome override */}
      <div style={{ marginBottom: '12px' }}>
        <label style={{ display: 'block', fontSize: '12px', color: '#aaa', marginBottom: '4px' }}>
          Biome Override (optional)
        </label>
        <select
          value={localSegment.biomeOverride || ''}
          onChange={(e) => updateField('biomeOverride', e.target.value || undefined)}
          style={{
            width: '100%',
            padding: '6px 10px',
            background: '#1a1a1a',
            border: '1px solid #333',
            borderRadius: '4px',
            color: '#fff',
            fontSize: '13px',
          }}
        >
          <option value="">Use World Biome</option>
          {BIOME_TYPES.map(b => (
            <option key={b.value} value={b.value}>{b.label}</option>
          ))}
        </select>
      </div>

      <div style={{ marginBottom: '12px' }}>
        <label style={{ display: 'block', fontSize: '12px', color: '#aaa', marginBottom: '4px' }}>
          Hydro event
        </label>
        <select
          value={localSegment.hydroKind || ''}
          onChange={(e) => updateField('hydroKind', (e.target.value || '') as EditorSegmentConfig['hydroKind'])}
          style={{
            width: '100%',
            padding: '6px 10px',
            background: '#1a1a1a',
            border: '1px solid #333',
            borderRadius: '4px',
            color: '#fff',
            fontSize: '13px',
          }}
        >
          <option value="">None</option>
          <option value="inflowPulse">Inflow pulse</option>
          <option value="vortex">Vortex sink</option>
          <option value="braid">Braid / dry tongue</option>
          <option value="roughness">Slush roughness</option>
          <option value="surge">Surge front</option>
        </select>
        {localSegment.hydroKind ? (
          <>
            <input
              type="text"
              placeholder="Hours (e.g. 14 or 14,15)"
              value={localSegment.hydroHours || ''}
              onChange={(e) => updateField('hydroHours', e.target.value)}
              style={{
                width: '100%',
                marginTop: '6px',
                padding: '6px 10px',
                background: '#1a1a1a',
                border: '1px solid #333',
                borderRadius: '4px',
                color: '#fff',
                fontSize: '13px',
              }}
            />
            <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
              <input
                type="number"
                min={0.5}
                max={80}
                step={0.5}
                placeholder="Radius"
                value={localSegment.hydroRadius ?? ''}
                onChange={(e) => updateField('hydroRadius', Number(e.target.value))}
                style={{
                  flex: 1,
                  padding: '6px 10px',
                  background: '#1a1a1a',
                  border: '1px solid #333',
                  borderRadius: '4px',
                  color: '#fff',
                  fontSize: '13px',
                }}
              />
              <input
                type="number"
                min={0}
                max={200}
                step={0.1}
                placeholder="Strength"
                value={localSegment.hydroStrength ?? ''}
                onChange={(e) => updateField('hydroStrength', Number(e.target.value))}
                style={{
                  flex: 1,
                  padding: '6px 10px',
                  background: '#1a1a1a',
                  border: '1px solid #333',
                  borderRadius: '4px',
                  color: '#fff',
                  fontSize: '13px',
                }}
              />
            </div>
          </>
        ) : null}
      </div>

      {/* Difficulty slider */}
      <SliderInput
        label="Difficulty"
        value={localSegment.difficulty}
        min={0}
        max={1}
        step={0.05}
        onChange={(v) => updateField('difficulty', v)}
      />

      {/* Width */}
      <NumberInput
        label="Width Override"
        value={localSegment.width || 0}
        min={20}
        max={80}
        onChange={(v) => updateField('width', v || undefined)}
      />
    </Section>
);
