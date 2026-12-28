import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { layoutRiver } from '../systems/map/riverLayout';
import { frameRiver } from './framing';
import { createBlankRiver } from './workshopTemplates';

describe('frameRiver', () => {
  it('puts the whole river in a wide, short viewport, downstream to the right', () => {
    const level = createBlankRiver();
    const camera = new THREE.PerspectiveCamera(50, 740 / 138, 0.5, 10000);
    const centre = frameRiver(camera, level);
    expect(centre).not.toBeNull();
    camera.updateMatrixWorld();

    const screen = [...layoutRiver(level).values()]
      .sort((a, b) => a.index - b.index)
      .flatMap((segment) => segment.curve.getPoints(8))
      .map((p) => p.clone().project(camera));
    for (const p of screen) {
      expect(Math.abs(p.x)).toBeLessThan(1);
      expect(Math.abs(p.y)).toBeLessThan(1);
    }
    expect(screen[screen.length - 1]!.x).toBeGreaterThan(screen[0]!.x);
  });
});
