import React from 'react';
import type { EditorSegmentConfig } from '../editorSegments';
import { NumberInput, Section, SliderInput } from './inspectorControls';
import type { UpdateField } from './BasicPropertiesSection';

type UpdateKey<K extends string> = (key: K, value: number) => void;

export const FlowSection: React.FC<{ localSegment: EditorSegmentConfig; updateField: UpdateField }> = ({
  localSegment,
  updateField,
}) => (
    <Section title="Flow Characteristics">
      <SliderInput
        label="Meander Strength"
        value={localSegment.meanderAmount ?? 1.2}
        min={0}
        max={3}
        step={0.1}
        onChange={(v) => updateField('meanderAmount', v)}
      />
      <SliderInput
        label="Vertical Bias"
        value={localSegment.verticalBias ?? -0.5}
        min={-3}
        max={0}
        step={0.1}
        onChange={(v) => updateField('verticalBias', v)}
      />
      <SliderInput
        label="Forward Momentum"
        value={localSegment.forwardMomentum ?? 1}
        min={0.1}
        max={2}
        step={0.1}
        onChange={(v) => updateField('forwardMomentum', v)}
      />
    </Section>
);

export const PhysicsSection: React.FC<{ localSegment: EditorSegmentConfig; updatePhysics: UpdateKey<string> }> = ({
  localSegment,
  updatePhysics,
}) => (
    <Section title="Physics">
      <SliderInput
        label="Gravity Multiplier"
        value={localSegment.physics?.gravityMultiplier ?? 1}
        min={0.5}
        max={2}
        step={0.1}
        onChange={(v) => updatePhysics('gravityMultiplier', v)}
      />
      <SliderInput
        label="Water Flow Intensity"
        value={localSegment.physics?.waterFlowIntensity ?? 1}
        min={0}
        max={3}
        step={0.1}
        onChange={(v) => updatePhysics('waterFlowIntensity', v)}
      />
      <SliderInput
        label="Friction"
        value={localSegment.physics?.friction ?? 1}
        min={0}
        max={1}
        step={0.05}
        onChange={(v) => updatePhysics('friction', v)}
      />
    </Section>
);

export const EffectsSection: React.FC<{ localSegment: EditorSegmentConfig; updateEffects: UpdateKey<string> }> = ({
  localSegment,
  updateEffects,
}) => (
    <Section title="Effects">
      <NumberInput
        label="Particle Count"
        value={localSegment.effects?.particleCount || 0}
        min={0}
        max={500}
        step={10}
        onChange={(v) => updateEffects('particleCount', v)}
      />
      <SliderInput
        label="Camera Shake"
        value={localSegment.effects?.cameraShake || 0}
        min={0}
        max={1}
        step={0.1}
        onChange={(v) => updateEffects('cameraShake', v)}
      />
      <SliderInput
        label="Fog Density"
        value={localSegment.effects?.fogDensity || 0}
        min={0}
        max={1}
        step={0.1}
        onChange={(v) => updateEffects('fogDensity', v)}
      />
    </Section>
);

/** Segment-relative: metres below the lowest / above the highest centreline point. */
export const SafeZoneSection: React.FC<{
  localSegment: EditorSegmentConfig;
  segmentIndex: number;
  totalSegments: number;
  updateSafeZone: UpdateKey<'yMin' | 'yMax' | 'respawnAt'>;
}> = ({ localSegment, segmentIndex, totalSegments, updateSafeZone }) => (
      <Section title="Safe Zone">
      <NumberInput
        label="Min Y (below path)"
        value={localSegment.safeZone?.yMin ?? -20}
        step={1}
        onChange={(v) => updateSafeZone('yMin', v)}
      />
      <NumberInput
        label="Max Y (above path)"
        value={localSegment.safeZone?.yMax ?? 20}
        step={1}
        onChange={(v) => updateSafeZone('yMax', v)}
      />
      <NumberInput
        label="Respawn Segment"
        value={localSegment.safeZone?.respawnAt ?? segmentIndex}
        min={0}
        max={totalSegments - 1}
        step={1}
        onChange={(v) => updateSafeZone('respawnAt', v)}
      />
    </Section>
);
