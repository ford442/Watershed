import React from 'react';
import type { EditorSegmentConfig } from '../editorSegments';
import { Section } from './inspectorControls';
import { DECORATION_TYPES } from './segmentOptions';

export const DecorationsSection: React.FC<{
  localSegment: EditorSegmentConfig;
  updateDecoration: (key: string, value: number) => void;
}> = ({ localSegment, updateDecoration }) => (
    <Section title="Decorations">
      {['vegetation', 'fauna', 'effects'].map(category => (
        <div key={category} style={{ marginBottom: '16px' }}>
          <h4 style={{ 
            fontSize: '11px', 
            textTransform: 'uppercase', 
            color: '#666',
            margin: '0 0 8px',
            letterSpacing: '0.5px',
          }}>
            {category}
          </h4>
          {DECORATION_TYPES.filter(d => d.category === category).map(dec => (
            <div key={dec.key} style={{ marginBottom: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '2px' }}>
                <label style={{ fontSize: '11px', color: '#888' }}>{dec.label}</label>
                <span style={{ fontSize: '11px', color: '#aaa' }}>
                  {localSegment.decorations?.[dec.key] || 0}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={dec.max}
                step={1}
                value={localSegment.decorations?.[dec.key] || 0}
                onChange={(e) => updateDecoration(dec.key, parseInt(e.target.value))}
                style={{
                  width: '100%',
                  height: '3px',
                  background: '#333',
                  borderRadius: '2px',
                  appearance: 'none',
                  cursor: 'pointer',
                }}
              />
            </div>
          ))}
        </div>
      ))}
    </Section>
);
