/**
 * Level Validator — waypoint geometry check, split out of levelValidator.ts
 * as a pure move.
 */

import * as THREE from 'three';
import type { ValidationError } from './validationReport';

/**
 * Validate waypoint geometry
 */
export function validateWaypoints(waypoints: number[][], errors: ValidationError[], warnings: ValidationError[]): void {
  if (waypoints.length < 4) {
    errors.push({
      field: 'world.track.waypoints',
      error: `At least 4 waypoints required, found ${waypoints.length}`,
      suggestion: 'Add more waypoints to define a complete curve',
    });
    return;
  }

  // Check for duplicate points
  const seen = new Set<string>();
  for (let i = 0; i < waypoints.length; i++) {
    const [x, y, z] = waypoints[i];
    const key = `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
    if (seen.has(key)) {
      errors.push({
        field: `world.track.waypoints[${i}]`,
        error: `Duplicate waypoint position: [${x}, ${y}, ${z}]`,
        suggestion: 'Move the waypoint to a unique position',
      });
    }
    seen.add(key);

    // Check distance to previous point
    if (i > 0) {
      const prev = waypoints[i - 1];
      const dist = Math.sqrt(
        Math.pow(x - prev[0], 2) +
        Math.pow(y - prev[1], 2) +
        Math.pow(z - prev[2], 2)
      );

      if (dist < 20) {
        warnings.push({
          field: `world.track.waypoints[${i}]`,
          error: `Waypoint very close to previous (${dist.toFixed(1)} units)`,
          suggestion: 'Increase distance to at least 20 units for smoother curves',
        });
      }

      if (dist > 150) {
        warnings.push({
          field: `world.track.waypoints[${i}]`,
          error: `Waypoint very far from previous (${dist.toFixed(1)} units)`,
          suggestion: 'Add intermediate waypoints for smoother curves',
        });
      }

      // Check downhill trend
      if (y > prev[1] + 5) {
        warnings.push({
          field: `world.track.waypoints[${i}]`,
          error: `Waypoint ${i} is significantly uphill from previous`,
          suggestion: 'Y values should generally decrease for natural water flow',
        });
      }
    }
  }

  // Test curve for self-intersection (simplified)
  try {
    const points = waypoints.map(p => new THREE.Vector3(p[0], p[1], p[2]));
    const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.5);
    
    // Sample points along curve to detect potential self-intersection
    const samples = 100;
    const samplePoints: THREE.Vector3[] = [];
    for (let i = 0; i <= samples; i++) {
      samplePoints.push(curve.getPoint(i / samples));
    }

    // Check for nearby points that aren't consecutive
    for (let i = 0; i < samplePoints.length; i++) {
      for (let j = i + 10; j < samplePoints.length; j++) {
        const dist = samplePoints[i].distanceTo(samplePoints[j]);
        if (dist < 5) {
          warnings.push({
            field: 'world.track.waypoints',
            error: `Track curve may self-intersect near sample points ${i} and ${j}`,
            suggestion: 'Adjust waypoints to create a non-intersecting path',
          });
          // Only report first intersection
          return;
        }
      }
    }
  } catch (e) {
    errors.push({
      field: 'world.track.waypoints',
      error: 'Failed to validate curve geometry',
      suggestion: 'Check that all waypoints are valid 3D coordinates',
    });
  }
}
