import * as THREE from 'three';
import {
  CUT_DISTANCE,
  JITTER_LENGTH,
  isCameraCut,
  jitterOffset,
  jitterProjection,
  sharpnessFor,
} from './temporalMath';

const jitters = () => Array.from({ length: JITTER_LENGTH }, (_, i) => jitterOffset(i, new THREE.Vector2()));

describe('jitterOffset', () => {
  it('stays inside the pixel, repeats, and centres on it', () => {
    const all = jitters();
    for (const j of all) {
      expect(Math.abs(j.x)).toBeLessThan(0.5);
      expect(Math.abs(j.y)).toBeLessThan(0.5);
    }
    expect(jitterOffset(JITTER_LENGTH + 3, new THREE.Vector2())).toEqual(all[3]);
    const mean = all.reduce((sum, j) => sum.add(j), new THREE.Vector2()).divideScalar(all.length);
    expect(mean.length()).toBeLessThan(0.06);
  });

  it('gives each of the four output pixels under a sample at scale 0.5 samples of its own', () => {
    const quadrants = [0, 0, 0, 0];
    for (const j of jitters()) quadrants[(j.x < 0 ? 0 : 1) + (j.y < 0 ? 0 : 2)]! += 1;
    expect(Math.min(...quadrants)).toBeGreaterThanOrEqual(3);
  });
});

describe('jitterProjection', () => {
  const pixelOf = (camera: THREE.Camera, point: THREE.Vector3) => {
    const ndc = point.clone().project(camera);
    return new THREE.Vector2(((ndc.x + 1) / 2) * 640, ((1 - ndc.y) / 2) * 360);
  };

  it.each([
    ['perspective', new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 500)],
    ['orthographic', new THREE.OrthographicCamera(-8, 8, 4.5, -4.5, 0.1, 500)],
  ])('moves a %s image by whole-frame pixels, x right and y down', (_, camera) => {
    const near = new THREE.Vector3(0.4, 0.2, -2);
    const far = new THREE.Vector3(-3, 2, -90);
    const before = [near, far].map((p) => pixelOf(camera, p));
    jitterProjection(camera.projectionMatrix, 0.3, -0.45, 640, 360);
    [near, far].forEach((p, i) => {
      const moved = pixelOf(camera, p).sub(before[i]!);
      expect(moved.x).toBeCloseTo(0.3, 6);
      expect(moved.y).toBeCloseTo(-0.45, 6);
    });
  });
});

describe('isCameraCut', () => {
  const pose = (z: number, yaw: number) =>
    new THREE.Matrix4().makeRotationY(yaw).setPosition(0, 0, z);

  it('passes a sprint and a fast look, and catches a respawn, a shot change and a NaN', () => {
    expect(isCameraCut(pose(0, 0), pose(-1.5, 0.3))).toBe(false);
    expect(isCameraCut(pose(0, 0), pose(-CUT_DISTANCE - 1, 0))).toBe(true);
    expect(isCameraCut(pose(0, 0), pose(0, 1.2))).toBe(true);
    expect(isCameraCut(pose(0, 0), pose(Number.NaN, 0))).toBe(true);
  });
});

describe('sharpnessFor', () => {
  it('leaves an unscaled spatial frame alone, exactly', () => {
    expect(sharpnessFor(1, false)).toBe(0);
  });

  it('is full by 0.7 without history, and gentler with it', () => {
    expect(sharpnessFor(0.85, false)).toBeGreaterThan(0);
    expect(sharpnessFor(0.7, false)).toBeCloseTo(sharpnessFor(0.5, false), 6);
    expect(sharpnessFor(1, true)).toBeGreaterThan(0);
    expect(sharpnessFor(0.5, true)).toBeLessThan(sharpnessFor(0.5, false));
  });
});
