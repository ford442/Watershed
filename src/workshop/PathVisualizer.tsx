/**
 * Path Visualizer Component
 *
 * Draws the river as the game lays it out (`systems/map/riverLayout.ts`), with segment
 * boundaries and difficulty colours.
 */

import React, { useMemo } from 'react';
import * as THREE from 'three';
import { Html } from '@react-three/drei';
import { WorkshopLine } from './viewportPrimitives';
import { type EditorSegmentConfig } from './editorSegments';
import { layoutRiver } from '../systems/map/riverLayout';
import type { LevelData } from '../systems/map/MapSystem.types';

interface PathVisualizerProps {
  level: LevelData;
  segments: EditorSegmentConfig[];
  selectedSegment?: number;
  onSelectSegment?: (index: number) => void;
  showSegmentBoundaries?: boolean;
  showDifficultyGradient?: boolean;
}

// Get color for difficulty
const getDifficultyColor = (difficulty: number): string => {
  if (difficulty < 0.2) return '#4ade80'; // Green
  if (difficulty < 0.4) return '#a3e635'; // Light green
  if (difficulty < 0.6) return '#facc15'; // Yellow
  if (difficulty < 0.8) return '#fb923c'; // Orange
  return '#ef4444'; // Red
};

export const PathVisualizer: React.FC<PathVisualizerProps> = ({
  level,
  segments,
  selectedSegment,
  onSelectSegment,
  showSegmentBoundaries = true,
  showDifficultyGradient = true,
}) => {
  // The segments in river order, each with the path the treadmill gives it.
  const river = useMemo(() => {
    const layout = layoutRiver(level);
    return [...segments]
      .sort((a, b) => a.index - b.index)
      .flatMap((segment) => {
        const laid = layout.get(segment.index);
        return laid ? [{ segment, points: laid.curve.getPoints(20) }] : [];
      });
  }, [level, segments]);

  const pathPoints = useMemo(() => river.flatMap((r) => r.points), [river]);

  // One plane where each segment starts.
  const segmentBoundaries = useMemo(
    () =>
      showSegmentBoundaries
        ? river.map(({ segment, points }) => ({ position: points[0]!, index: segment.index, difficulty: segment.difficulty }))
        : [],
    [river, showSegmentBoundaries],
  );

  const start = pathPoints[0];
  if (!start) return null;

  return (
    <group name="path-visualizer">
      {/* Main path line */}
      <WorkshopLine
        points={pathPoints}
        color="#4a9eff"
        width={0.4}
      />

      {/* Difficulty-colored segments */}
      {showDifficultyGradient && river.map(({ segment, points }) => (
        <WorkshopLine
          key={`diff-${segment.index}`}
          points={points}
          color={getDifficultyColor(segment.difficulty)}
          width={0.9}
          opacity={0.6}
        />
      ))}

      {/* Segment boundary planes */}
      {segmentBoundaries.map((boundary) => (
        <group key={`boundary-${boundary.index}`} position={boundary.position}>
          {/* Vertical plane marker */}
          <mesh rotation={[0, 0, 0]}>
            <planeGeometry args={[20, 15]} />
            <meshBasicMaterial 
              color={getDifficultyColor(boundary.difficulty)}
              transparent
              opacity={0.15}
              side={THREE.DoubleSide}
            />
          </mesh>
          
          {/* Selection highlight */}
          {selectedSegment === boundary.index && (
            <mesh rotation={[0, 0, 0]}>
              <planeGeometry args={[22, 17]} />
              <meshBasicMaterial 
                color="#ffffff"
                transparent
                opacity={0.3}
                side={THREE.DoubleSide}
              />
            </mesh>
          )}

          {/* Boundary line */}
          <mesh rotation={[0, 0, 0]} position={[0, 0, 0]}>
            <planeGeometry args={[0.2, 15]} />
            <meshBasicMaterial 
              color={getDifficultyColor(boundary.difficulty)}
              transparent
              opacity={0.8}
            />
          </mesh>

          {/* Click target (invisible but clickable) */}
          <mesh 
            rotation={[0, 0, 0]}
            onClick={() => onSelectSegment?.(boundary.index)}
            visible={false}
          >
            <planeGeometry args={[25, 20]} />
            <meshBasicMaterial transparent opacity={0} />
          </mesh>

          {/* Segment label */}
          <Html position={[0, 8, 0]} center>
            <div style={{
              background: '#1a1a1a',
              color: getDifficultyColor(boundary.difficulty),
              padding: '4px 8px',
              borderRadius: '4px',
              fontSize: '11px',
              fontWeight: 'bold',
              whiteSpace: 'nowrap',
            }}>
              Seg {boundary.index}
            </div>
          </Html>
        </group>
      ))}

      {/* Legend */}
      <group position={[start.x + 30, start.y + 10, start.z]}>
        <Html center>
          <div style={{
            background: 'rgba(10, 10, 10, 0.9)',
            padding: '12px',
            borderRadius: '8px',
            color: 'white',
            fontSize: '12px',
          }}>
            <div style={{ fontWeight: 'bold', marginBottom: '8px' }}>Difficulty</div>
            {[
              { label: 'Easy (0.0-0.2)', color: '#4ade80' },
              { label: 'Medium (0.4-0.6)', color: '#facc15' },
              { label: 'Hard (0.6-0.8)', color: '#fb923c' },
              { label: 'Extreme (0.8+)', color: '#ef4444' },
            ].map(item => (
              <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                <span style={{ width: '12px', height: '12px', background: item.color, borderRadius: '2px' }} />
                <span>{item.label}</span>
              </div>
            ))}
          </div>
        </Html>
      </group>
    </group>
  );
};
