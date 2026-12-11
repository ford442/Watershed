import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clampToCanyon, PHOTO_HALF_WIDTH, PHOTO_MAX_ABOVE, PHOTO_MIN_ABOVE } from './photoBounds';
import { poseLooking, stepFly, PITCH_LIMIT, type FlyInput } from './photoFly';
import { photoExposureScale, photoLook } from './photoLook';
import { currentPhotoHour, restoreSky } from './photoSky';
import { usePhotoStore } from './photoState';
import { getSkyClock, resetSkyClock, tickSkyClock } from '../sky/skyClock';
import type { SegmentFrame } from '../map/segmentFrames';

const frame = (samples: [number, number, number][]): SegmentFrame =>
  ({ index: 0, zStart: samples[0]![2], zEnd: samples.at(-1)![2], pathYMin: 0, pathYMax: 0, samples }) as SegmentFrame;
// A river running down −z that has already fallen 300 m: heights are segment-relative.
const river = frame([[0, -300, -10], [0, -301, -60], [0, -302, -110]]);
const none: FlyInput = { right: 0, forward: 0, up: 0, lookYaw: 0, lookPitch: 0, boost: 1 };

describe('photo camera bounds', () => {
  it('holds the camera inside the canyon, relative to the centreline', () => {
    const p = { x: 500, y: 9000, z: -60 };
    expect(clampToCanyon(p, [river], { x: 0, y: -300, z: -10 })).toBe(true);
    expect(p.x).toBeCloseTo(PHOTO_HALF_WIDTH);
    expect(p.y).toBeCloseTo(-301 + PHOTO_MAX_ABOVE);
    const low = { x: 0, y: -999, z: -60 };
    clampToCanyon(low, [river], { x: 0, y: 0, z: 0 });
    expect(low.y).toBeCloseTo(-301 + PHOTO_MIN_ABOVE);
  });
  it('leaves a point inside alone, and uses the start with no frames', () => {
    const p = { x: 3, y: -295, z: -60 };
    expect(clampToCanyon(p, [river], { x: 0, y: 0, z: 0 })).toBe(false);
    const q = { x: 400, y: 0, z: 0 };
    expect(clampToCanyon(q, [], { x: 0, y: 0, z: 0 })).toBe(true);
    expect(Math.hypot(q.x, q.z)).toBeLessThanOrEqual(40.0001);
  });
});

describe('photo fly', () => {
  it('flies where it looks, level, and clamps the pitch', () => {
    const pose = poseLooking(0, 0, 0, 0, 0, -1);
    stepFly(pose, { ...none, forward: 1 }, 1);
    expect(pose.z).toBeCloseTo(-6);
    expect(pose.x).toBeCloseTo(0);
    stepFly(pose, { ...none, lookPitch: -100 }, 0.016);
    expect(pose.pitch).toBeCloseTo(PITCH_LIMIT);
    stepFly(pose, { ...none, lookYaw: Math.PI / 2 }, 0);
    stepFly(pose, { ...none, right: 1 }, 1);
    expect(Number.isFinite(pose.x + pose.z)).toBe(true);
  });
  it('strafes right of where it looks', () => {
    const pose = poseLooking(0, 0, 0, 0, 0, -1);
    stepFly(pose, { ...none, right: 1 }, 1);
    expect(pose.x).toBeCloseTo(6);
  });
});

describe('photo look and sky', () => {
  beforeEach(() => resetSkyClock(9));
  afterEach(() => { restoreSky(); usePhotoStore.getState().end(); });

  it('exposure is a power of two and clamped', () => {
    expect(photoExposureScale(0)).toBe(1);
    expect(photoExposureScale(1)).toBe(2);
    expect(photoExposureScale(99)).toBe(8);
    expect(photoExposureScale(Number.NaN)).toBe(1);
  });

  it('scrubbing the hour then leaving puts the run clock back exactly', () => {
    tickSkyClock(123.456);
    const before = { hour: getSkyClock().hour, launch: getSkyClock().launchHour, elapsed: getSkyClock().elapsedSimSec };
    usePhotoStore.getState().begin(70);
    usePhotoStore.getState().setHour(21);
    expect(currentPhotoHour()).toBeCloseTo(21, 3);
    usePhotoStore.getState().setHour(4);
    usePhotoStore.getState().end();
    const after = getSkyClock();
    expect(after.hour).toBe(before.hour);
    expect(after.launchHour).toBe(before.launch);
    expect(after.elapsedSimSec).toBe(before.elapsed);
  });

  it('writes the post-chain look and resets it on exit; one capture at a time', () => {
    const s = usePhotoStore.getState();
    s.begin(80);
    s.setExposureEv(1.5);
    s.setDofOn(true);
    s.setDofFocusM(40);
    expect(photoLook).toMatchObject({ exposureEv: 1.5, dofOn: true, dofFocusM: 40 });
    s.capture(2);
    const first = usePhotoStore.getState().request;
    s.capture(1);
    expect(usePhotoStore.getState().request).toBe(first);
    s.end();
    expect(photoLook).toMatchObject({ exposureEv: 0, dofOn: false });
    expect(usePhotoStore.getState().request).toBeNull();
  });

  it('ignores a capture while closed, and clamps the lens', () => {
    usePhotoStore.getState().capture(1);
    expect(usePhotoStore.getState().request).toBeNull();
    usePhotoStore.getState().begin(500);
    expect(usePhotoStore.getState().fov).toBe(110);
  });
});
