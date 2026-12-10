/**
 * Segment Inspector Component
 * 
 * Property editor for individual track segments.
 * Provides real-time JSON updates and visual feedback.
 */

import React, { useState, useCallback, useEffect } from 'react';
import type { EditorSegmentConfig } from './editorSegments';
import type { EditorValidationError } from './levelEditorValidator';


import { BasicPropertiesSection } from './inspector/BasicPropertiesSection';
import { DecorationsSection } from './inspector/DecorationsSection';
import { HazardSection } from './inspector/HazardSection';
import { EffectsSection, FlowSection, PhysicsSection, SafeZoneSection } from './inspector/TuningSections';

interface SegmentInspectorProps {
  segment: EditorSegmentConfig | null;
  totalSegments: number;
  onChange: (segment: EditorSegmentConfig) => void;
  onSelectSegment: (index: number) => void;
  errors?: EditorValidationError[];
}

export const SegmentInspector: React.FC<SegmentInspectorProps> = ({
  segment,
  totalSegments,
  onChange,
  onSelectSegment,
  errors = [],
}) => {
  const [localSegment, setLocalSegment] = useState<EditorSegmentConfig | null>(segment);
  const [hasChanges, setHasChanges] = useState(false);

  // Sync with parent
  useEffect(() => {
    setLocalSegment(segment);
    setHasChanges(false);
  }, [segment]);

  // Debounced update
  useEffect(() => {
    if (!localSegment || !hasChanges) return;
    
    const timer = setTimeout(() => {
      onChange(localSegment);
      setHasChanges(false);
    }, 100);

    return () => clearTimeout(timer);
  }, [localSegment, hasChanges, onChange]);

  const updateField = useCallback(<K extends keyof EditorSegmentConfig>(
    field: K,
    value: EditorSegmentConfig[K]
  ) => {
    if (!localSegment) return;
    setLocalSegment({ ...localSegment, [field]: value });
    setHasChanges(true);
  }, [localSegment]);

  const updateDecoration = useCallback((key: string, value: number) => {
    if (!localSegment) return;
    setLocalSegment({
      ...localSegment,
      decorations: { ...localSegment.decorations, [key]: value },
    });
    setHasChanges(true);
  }, [localSegment]);

  const updatePhysics = useCallback((key: string, value: number) => {
    if (!localSegment) return;
    setLocalSegment({
      ...localSegment,
      physics: { ...localSegment.physics, [key]: value },
    });
    setHasChanges(true);
  }, [localSegment]);

  const updateEffects = useCallback((key: string, value: number) => {
    if (!localSegment) return;
    setLocalSegment({
      ...localSegment,
      effects: { ...localSegment.effects, [key]: value },
    });
    setHasChanges(true);
  }, [localSegment]);

  const updateSafeZone = useCallback((key: 'yMin' | 'yMax' | 'respawnAt', value: number) => {
    if (!localSegment) return;
    // A segment with no safe zone yet starts from the defaults the inputs display.
    setLocalSegment({
      ...localSegment,
      safeZone: { yMin: -20, yMax: 20, ...localSegment.safeZone, [key]: value },
    });
    setHasChanges(true);
  }, [localSegment]);

  const resetToDefaults = useCallback(() => {
    if (!localSegment) return;
    setLocalSegment({
      ...localSegment,
      type: 'normal',
      difficulty: 0.3,
      meanderAmount: 1.2,
      verticalBias: -0.5,
      forwardMomentum: 1.0,
      decorations: {},
      physics: {},
      effects: {},
    });
    setHasChanges(true);
  }, [localSegment]);

  // Get errors for this segment
  const segmentErrors = errors.filter(e => e.field?.includes(`segments[${segment?.index}]`));
  const hasErrors = segmentErrors.length > 0;

  if (!segment || !localSegment) {
    return (
      <div style={{
        padding: '20px',
        color: '#888',
        textAlign: 'center',
        fontSize: '13px',
      }}>
        Select a segment to edit its properties
      </div>
    );
  }

  // Calculate difficulty color
  const difficultyColor = localSegment.difficulty < 0.3 
    ? '#4ade80' 
    : localSegment.difficulty < 0.6 
    ? '#facc15' 
    : localSegment.difficulty < 0.8 
    ? '#fb923c' 
    : '#ef4444';

  return (
    <div style={{
      width: '280px',
      background: '#0a0a0a',
      borderRight: '1px solid #222',
      color: '#fff',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: '13px',
      overflowY: 'auto',
      height: '100%',
    }}>
      {/* Header */}
      <div style={{ padding: '16px', borderBottom: '1px solid #222' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
          <select
            value={segment.index}
            onChange={(e) => onSelectSegment(parseInt(e.target.value))}
            style={{
              flex: 1,
              padding: '8px 12px',
              background: '#1a1a1a',
              border: '1px solid #333',
              borderRadius: '4px',
              color: '#fff',
              fontSize: '13px',
              cursor: 'pointer',
            }}
          >
            {Array.from({ length: totalSegments }, (_, i) => (
              <option key={i} value={i}>Segment {i + 1}</option>
            ))}
          </select>
          {hasErrors && (
            <span style={{ color: '#ef4444', fontSize: '16px' }} title="Has validation errors">
              ⚠
            </span>
          )}
        </div>

        {/* Name input */}
        <input
          type="text"
          placeholder="Segment name..."
          value={localSegment.name || ''}
          onChange={(e) => updateField('name', e.target.value)}
          style={{
            width: '100%',
            padding: '8px 12px',
            background: '#1a1a1a',
            border: '1px solid #333',
            borderRadius: '4px',
            color: '#fff',
            fontSize: '13px',
            marginBottom: '12px',
          }}
        />

        {/* Difficulty indicator */}
        <div style={{ 
          padding: '8px 12px', 
          background: `${difficultyColor}20`,
          border: `1px solid ${difficultyColor}40`,
          borderRadius: '4px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}>
          <span style={{ fontSize: '12px', color: '#aaa' }}>Difficulty</span>
          <span style={{ 
            fontSize: '12px', 
            fontWeight: 600,
            color: difficultyColor,
          }}>
            {localSegment.difficulty < 0.2 ? 'Very Easy' :
             localSegment.difficulty < 0.4 ? 'Easy' :
             localSegment.difficulty < 0.6 ? 'Medium' :
             localSegment.difficulty < 0.8 ? 'Hard' : 'Extreme'}
          </span>
        </div>
      </div>

      {/* Properties */}
      <div style={{ padding: '16px' }}>
        <BasicPropertiesSection localSegment={localSegment} updateField={updateField} />

        <FlowSection localSegment={localSegment} updateField={updateField} />

        <HazardSection localSegment={localSegment} updateField={updateField} />

        <PhysicsSection localSegment={localSegment} updatePhysics={updatePhysics} />

        <DecorationsSection localSegment={localSegment} updateDecoration={updateDecoration} />

        <EffectsSection localSegment={localSegment} updateEffects={updateEffects} />

        <SafeZoneSection
          localSegment={localSegment}
          segmentIndex={segment.index}
          totalSegments={totalSegments}
          updateSafeZone={updateSafeZone}
        />

        {/* Reset button */}
        <button
          onClick={resetToDefaults}
          style={{
            width: '100%',
            padding: '10px',
            marginTop: '16px',
            background: '#1a1a1a',
            border: '1px solid #333',
            borderRadius: '4px',
            color: '#888',
            fontSize: '12px',
            cursor: 'pointer',
            transition: 'all 0.2s',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = '#2a2a2a';
            e.currentTarget.style.color = '#fff';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = '#1a1a1a';
            e.currentTarget.style.color = '#888';
          }}
        >
          Reset to Defaults
        </button>
      </div>
    </div>
  );
};

