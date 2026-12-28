/**
 * An authored whirlpool pulls whatever steps the sim: the page's vehicle and a headless one
 * (#660 C; it used to be the page's alone).
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RapierBody } from '../../physics/rapierTypes';
import type { SimContext } from '../../sim/core/SimCore';
import { gameEvents } from '../events/GameEvents';
import type { SegmentData } from '../map/ChunkManager';

const owned = vi.hoisted(() => ({ ids: new Set<number>() }));
vi.mock('./hydroEvents', async (original) => ({ ...(await original<object>()), hydroVortexSegments: () => owned.ids }));

import { createVortexSimSystem } from './vortexSimSystem';

const DT = 1 / 60;
const at = new THREE.Vector3();
const impulses: { x: number; y: number; z: number }[] = [];
const body = {
  translation: () => at,
  applyImpulse: ({ x, y, z }: THREE.Vector3) => void impulses.push({ x, y, z }),
  applyTorqueImpulse: () => {},
} as unknown as RapierBody;

const segment = {
  id: 6,
  config: { vortex: { radius: 12, strength: 1 } },
  flowSpeed: 1,
  segmentState: 'Normal',
  segmentPath: new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -50), new THREE.Vector3(0, 0, -100)]),
} as unknown as SegmentData;

const system = (segments: SegmentData[] = [segment], getBody: () => RapierBody | null = () => body) =>
  createVortexSimSystem({ getBody, getSegments: () => segments });
const ctx = (paused = false) => ({ paused }) as SimContext;
const entered = vi.fn();
let off = () => {};

beforeEach(() => {
  impulses.length = 0;
  owned.ids = new Set();
  entered.mockClear();
  off = gameEvents.on('vortex-enter', entered);
  // 4 m to the right of the funnel's centre (path t 0.55).
  at.copy(segment.segmentPath.getPoint(0.55)).add(new THREE.Vector3(4, 0, 0));
});
afterEach(() => off());

describe('the vortex system', () => {
  it('pulls a body inside the funnel towards its centre, and announces it once', () => {
    const vortex = system();
    vortex.step(ctx(), DT);
    vortex.step(ctx(), DT);
    expect(impulses).toHaveLength(2);
    expect(impulses[0]!.x).toBeLessThan(0);
    expect(entered).toHaveBeenCalledTimes(1);
  });

  it('leaves alone a body outside it, a paused run, and a run with no vehicle', () => {
    at.x += 200;
    system().step(ctx(), DT);
    at.x -= 200;
    system().step(ctx(true), DT);
    system([segment], () => null).step(ctx(), DT);
    expect(impulses).toEqual([]);
    expect(entered).not.toHaveBeenCalled();
  });

  it('leaves a segment whose swirl the water field carries to the field', () => {
    owned.ids = new Set([6]);
    system().step(ctx(), DT);
    expect(impulses).toEqual([]);
  });

  it('announces the next run’s whirlpool afresh', () => {
    const vortex = system();
    vortex.step(ctx(), DT);
    vortex.reset?.(ctx());
    vortex.step(ctx(), DT);
    expect(entered).toHaveBeenCalledTimes(2);
  });
});
