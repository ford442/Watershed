/**
 * DifficultyLegend — the key to the river line's colours, in a corner of the viewport. It is page
 * furniture, not a thing in the scene: anchored beside the river it lay across it.
 */
import React from 'react';

const LEVELS = [
  { label: 'Easy (0.0-0.2)', color: '#4ade80' },
  { label: 'Medium (0.4-0.6)', color: '#facc15' },
  { label: 'Hard (0.6-0.8)', color: '#fb923c' },
  { label: 'Extreme (0.8+)', color: '#ef4444' },
];

export function DifficultyLegend() {
  return (
    <div className="workshop-legend">
      <strong>Difficulty</strong>
      {LEVELS.map((level) => (
        <span key={level.label} className="workshop-legend-item">
          <span className="workshop-legend-swatch" style={{ background: level.color }} />
          {level.label}
        </span>
      ))}
    </div>
  );
}
