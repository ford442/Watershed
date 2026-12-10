import { describe, expect, it } from 'vitest';
import { findPathDrops, ghostPathFromPoints, samplePath } from './ghostPath';
import { normalizeRail, sampleRail } from './rail';
import {
  AUTO_SHOT_SECONDS,
  createRigContext,
  createRigState,
  headingAt,
  shotFor,
  stepRig,
  type RigInput,
} from './cameraRigs';
import { pickAudioCodec, pickVideoCodec, videoCandidates } from './codecPick';
import { vec3, type CameraPose, type RailKeyframe } from './directorTypes';
import * as THREE from 'three';
import { createCameraSnapshot, lendView, restoreCamera } from './cameraSwap';
import { DIRECTOR_TEXT, directorText, type DirectorTextKey } from './directorText';

/** A straight run downstream (−Z) at 10 m/s, sampled at 10 Hz, with an optional fall in the middle. */
function straightPath(seconds: number, fall?: { fromS: number; toS: number; metres: number }) {
  const n = seconds * 10 + 1;
  const xyz = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    const t = i / 10;
    let y = -t * 0.5; // a gentle river
    if (fall) {
      const u = Math.min(Math.max((t - fall.fromS) / (fall.toS - fall.fromS), 0), 1);
      y -= u * fall.metres;
    }
    xyz[i * 3] = 0;
    xyz[i * 3 + 1] = y;
    xyz[i * 3 + 2] = -t * 10;
  }
  return ghostPathFromPoints(xyz, 100);
}

function input(tMs: number, path = straightPath(30)): RigInput {
  const player = samplePath(path, tMs, vec3());
  return { tMs, dtSec: 1 / 60, player, velocity: vec3(0, 0, -10), waterY: null };
}

describe('ghostPath', () => {
  it('interpolates between samples and clamps at the ends', () => {
    const path = straightPath(10);
    expect(samplePath(path, 150, vec3()).z).toBeCloseTo(-1.5, 5);
    expect(samplePath(path, -500, vec3()).z).toBeCloseTo(0, 5);
    expect(samplePath(path, 99_000, vec3()).z).toBeCloseTo(-100, 4);
    expect(path.durationMs).toBe(10_000);
  });

  it('finds a waterfall and ignores the river grade', () => {
    expect(findPathDrops(straightPath(30))).toEqual([]);
    const drops = findPathDrops(straightPath(30, { fromS: 12, toS: 13, metres: 15 }));
    expect(drops).toHaveLength(1);
    expect(drops[0].startMs).toBeGreaterThanOrEqual(11_900);
    expect(drops[0].endMs).toBeLessThanOrEqual(13_100);
    expect(drops[0].fall).toBeGreaterThan(14);
  });

  it('skips a drop too small to fly by', () => {
    expect(findPathDrops(straightPath(30, { fromS: 12, toS: 12.3, metres: 2.5 }))).toEqual([]);
  });
});

describe('rail', () => {
  const key = (tMs: number, z: number, fov = 60): RailKeyframe => ({
    tMs,
    position: [0, 5, z],
    target: [0, 0, z - 10],
    fov,
  });

  it('passes through its keyframes and holds outside them', () => {
    const rail = normalizeRail([key(2000, -20, 50), key(0, 0, 70), key(4000, -40, 50)]);
    const pose: CameraPose = { position: vec3(), target: vec3(), fov: 0 };
    expect(sampleRail(rail, 0, pose)).toBe(true);
    expect(pose.position.z).toBeCloseTo(0);
    expect(pose.fov).toBe(70);
    sampleRail(rail, 2000, pose);
    expect(pose.position.z).toBeCloseTo(-20);
    // An end segment eases (its outer control point is clamped) …
    sampleRail(rail, 1000, pose);
    expect(pose.position.z).toBeLessThan(0);
    expect(pose.position.z).toBeGreaterThan(-20);
    expect(pose.fov).toBeCloseTo(60);
    // … an interior one on evenly spaced, collinear keys is the straight line.
    const even = normalizeRail([key(0, 0), key(2000, -20), key(4000, -40), key(6000, -60)]);
    sampleRail(even, 3000, pose);
    expect(pose.position.z).toBeCloseTo(-30, 5);
    sampleRail(rail, 9000, pose);
    expect(pose.position.z).toBeCloseTo(-40);
  });

  it('drops non-finite keyframes and keeps the last of two at one time', () => {
    const rail = normalizeRail([key(1000, 0), { ...key(500, 0), fov: Number.NaN }, key(1000, -5)]);
    expect(rail).toHaveLength(1);
    expect(rail[0].position[2]).toBe(-5);
    expect(sampleRail([], 0, { position: vec3(), target: vec3(), fov: 0 })).toBe(false);
  });
});

describe('cameraRigs', () => {
  it('heads down the ghost line', () => {
    const ctx = createRigContext(straightPath(30));
    const h = headingAt(ctx, input(5000), vec3());
    expect(h.z).toBeCloseTo(-1, 5);
    expect(h.x).toBeCloseTo(0, 5);
  });

  it('chase sits behind and above the player, looking ahead', () => {
    const ctx = createRigContext(straightPath(30));
    const state = createRigState();
    const frame = input(5000);
    const pose = stepRig('chase', ctx, state, frame)!;
    expect(pose.position.z).toBeGreaterThan(frame.player.z); // behind = upstream (+Z)
    expect(pose.position.y).toBeGreaterThan(frame.player.y);
    expect(pose.target.z).toBeLessThan(frame.player.z);
  });

  it('player mode hands the frame back to the gameplay camera', () => {
    const ctx = createRigContext(straightPath(30));
    expect(stepRig('player', ctx, createRigState(), input(0))).toBeNull();
  });

  it('auto cuts on a fixed schedule and flies by a drop', () => {
    const ctx = createRigContext(straightPath(60, { fromS: 40, toS: 41, metres: 20 }));
    expect(shotFor('auto', ctx, 0)).toBe('chase');
    expect(shotFor('auto', ctx, AUTO_SHOT_SECONDS * 1000 + 1)).toBe('drone');
    expect(shotFor('auto', ctx, AUTO_SHOT_SECONDS * 2000 + 1)).toBe('water');
    expect(shotFor('auto', ctx, 40_500)).toBe('flyby');
    expect(shotFor('flyby', ctx, 10_000)).toBe('chase');
    expect(shotFor('rail', ctx, 0)).toBe('chase'); // no keyframes yet
  });

  it('water camera parks ahead on the water and moves on once passed', () => {
    const path = straightPath(30);
    const ctx = createRigContext(path);
    const state = createRigState();
    const first = { ...stepRig('water', ctx, state, input(2000, path))!.position };
    expect(first.z).toBeLessThan(samplePath(path, 2000, vec3()).z);
    // Still ahead a second later: parked.
    expect(stepRig('water', ctx, state, input(3000, path))!.position.z).toBeCloseTo(first.z);
    // Well past it: re-anchored further downstream.
    expect(stepRig('water', ctx, state, input(6000, path))!.position.z).toBeLessThan(first.z - 10);
  });

  it('is deterministic: two rigs fed the same frames frame identically', () => {
    const path = straightPath(60, { fromS: 40, toS: 41, metres: 20 });
    const ctx = createRigContext(path);
    const run = () => {
      const state = createRigState();
      const out: number[] = [];
      for (let f = 0; f < 60 * 50; f += 7) {
        const pose = stepRig('auto', ctx, state, input((f * 1000) / 60, path))!;
        out.push(pose.position.x, pose.position.y, pose.position.z, pose.target.z, pose.fov);
      }
      return out;
    };
    const a = run();
    expect(a.every(Number.isFinite)).toBe(true);
    expect(run()).toEqual(a);
  });
});

describe('codecPick', () => {
  it('prefers H.264 at a level that holds 1080p60', async () => {
    const pick = await pickVideoCodec(1920, 1080, 60, () => Promise.resolve(true));
    expect(pick?.codec).toBe('avc');
    expect(pick?.config.codec).toBe('avc1.64002A');
  });

  it('falls through to AV1, then VP9, then nothing', async () => {
    const onlyAv1 = await pickVideoCodec(1920, 1080, 60, (c) => Promise.resolve(c.codec.startsWith('av01')));
    expect(onlyAv1?.codec).toBe('av1');
    const onlyVp9 = await pickVideoCodec(1280, 720, 60, (c) => Promise.resolve(c.codec.startsWith('vp09')));
    expect(onlyVp9?.codec).toBe('vp9');
    expect(await pickVideoCodec(1920, 1080, 60, () => Promise.reject(new Error('no')))).toBeNull();
  });

  it('raises the H.264 level above 1080p60', () => {
    expect(videoCandidates(2560, 1440, 60)[0].config.codec).toBe('avc1.640033');
  });

  it('picks AAC, else Opus', async () => {
    expect((await pickAudioCodec(() => Promise.resolve(true)))?.codec).toBe('aac');
    expect((await pickAudioCodec((c) => Promise.resolve(c.codec === 'opus')))?.codec).toBe('opus');
    expect(await pickAudioCodec(() => Promise.resolve(false))).toBeNull();
  });
});

describe('cameraSwap', () => {
  const bits = (cam: THREE.PerspectiveCamera) => [
    ...cam.position.toArray(),
    ...cam.quaternion.toArray(),
    cam.rotation.x,
    cam.rotation.y,
    cam.rotation.z,
    ...cam.matrix.elements,
    ...cam.matrixWorld.elements,
    ...cam.matrixWorldInverse.elements,
    ...cam.projectionMatrix.elements,
    ...cam.projectionMatrixInverse.elements,
    cam.fov,
    cam.aspect,
    cam.near,
    cam.far,
    cam.zoom,
  ];

  it('restores the gameplay camera bit for bit after lending it a view', () => {
    const game = new THREE.PerspectiveCamera(75, 1280 / 720, 0.1, 1500);
    game.position.set(1.234567891, -6.5, -10.000001);
    // An Euler whose quaternion round trip is not exact to the last bit.
    game.rotation.set(0.1 + 1e-12, -2.9 + 3e-13, 0.0000003, 'YXZ');
    game.updateMatrixWorld(true);
    const before = bits(game);

    const view = new THREE.PerspectiveCamera(42, 1, 0.1, 900);
    view.position.set(20, 5, -40);
    view.lookAt(0, -6, -10);
    const snapshot = createCameraSnapshot();
    lendView(game, view, 16 / 9, snapshot);
    expect(game.fov).toBe(42);
    expect(game.position.x).toBe(20);

    restoreCamera(game, snapshot);
    const after = bits(game);
    for (let i = 0; i < before.length; i++) expect(Object.is(after[i], before[i]), `field ${i}`).toBe(true);
    expect(game.rotation.order).toBe('YXZ');
    // Spent: a second restore changes nothing.
    game.position.x = 99;
    restoreCamera(game, snapshot);
    expect(game.position.x).toBe(99);
  });
});

describe('directorText', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  it('has every key in every locale, with the same placeholders', () => {
    const keys = Object.keys(DIRECTOR_TEXT.en) as DirectorTextKey[];
    for (const locale of Object.keys(DIRECTOR_TEXT) as (keyof typeof DIRECTOR_TEXT)[]) {
      expect(Object.keys(DIRECTOR_TEXT[locale]).sort(), locale).toEqual([...keys].sort());
      for (const key of keys) {
        expect(DIRECTOR_TEXT[locale][key].trim().length, `${locale} ${key}`).toBeGreaterThan(0);
        expect(placeholders(DIRECTOR_TEXT[locale][key]), `${locale} ${key}`).toEqual(placeholders(DIRECTOR_TEXT.en[key]));
      }
    }
  });

  it('fills placeholders', () => {
    expect(directorText('en', 'exporting', { percent: '42%' })).toBe('Exporting… 42%');
    expect(directorText('fr', 'clock', { time: '0:01', duration: '0:30' })).toBe('0:01 / 0:30');
  });
});
