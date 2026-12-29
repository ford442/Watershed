/**
 * The run clock's own rules, over a fake root: what it waits for, how many steps a display frame
 * takes, and how a run ends. That such a run verifies is `pnpm test:league-smoke`'s and
 * `pnpm test:race-smoke`'s.
 */
import * as THREE from 'three';
import type { RootState } from '@react-three/fiber';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ live: true, swe: true, hazards: true, settled: true, record: { claim: { finishStep: 4 } } as unknown }));
vi.mock('../../input/scriptedRun', async (original) => ({ ...(await original<object>()), isScriptedRunLive: () => world.live }));
vi.mock('../../systems/water/WaterForceRegistry', async (original) => ({ ...(await original<object>()), isSweSettled: () => world.swe }));
vi.mock('../../systems/hazards/hazardSimSystem', async (original) => ({ ...(await original<object>()), isHazardRuntimeSettled: () => world.hazards }));
vi.mock('./treadmillSettled', () => ({ isTreadmillSettled: () => world.settled }));
vi.mock('../runRecordFile', () => ({ currentRunRecordFile: vi.fn(() => world.record) }));
vi.mock('../../systems/runRecord/wsrunFile', async (original) => ({ ...(await original<object>()), exportWsRunToJson: () => 'RECORD' }));

import { INPUT_FIXED_DT_MS } from '../../input/InputFrame';
import { runClockPhase, setRunClock } from '../../input/fixedClock';
import { runSimCore } from '../../sim/core/SimCore';
import { useGameStore } from '../../systems/GameState';
import { NO_ASSISTS } from '../../systems/settings/access';
import { setLiveAssists } from '../../systems/settings/accessRuntime';
import { RUN_CLOCK_MAX_STEPS_PER_FRAME, createRunClock, type RunClockHost, type RunClockStatus } from './runClock';

const FRAME = INPUT_FIXED_DT_MS;
const setGameSpeed = (gameSpeed: number) => setLiveAssists({ ...NO_ASSISTS, gameSpeed });
let root: { frameloop: string; camera: THREE.PerspectiveCamera; clock: { elapsedTime: number }; gl: { render: () => void }; advance: (t: number) => void };
let steps: number;
/** Runs inside the step it names (1-based). */
let onStep: (n: number) => void;
let reports: RunClockStatus[];
const status = () => reports.at(-1)!;
const states = () => reports.map((it) => it.state);

function host(more: Partial<RunClockHost> = {}): RunClockHost {
  return {
    getRoot: () => root as unknown as RootState,
    getBody: () => ({ translation: () => ({ x: 1, y: 2, z: 3 }) }) as never,
    flush: (fn) => fn(),
    epochMs: () => 5_000,
    report: (next) => void reports.push(next),
    ...more,
  };
}

beforeEach(() => {
  Object.assign(world, { live: true, swe: true, hazards: true, settled: true, record: { claim: { finishStep: 4 } } });
  steps = 0;
  onStep = () => {};
  reports = [];
  root = {
    frameloop: 'never',
    camera: new THREE.PerspectiveCamera(),
    clock: { elapsedTime: 9 },
    gl: { render: () => {} },
    advance: () => {
      steps += 1;
      onStep(steps);
    },
  };
  root.camera.position.set(50, 50, 50);
  runSimCore().reset();
  useGameStore.setState({ isPaused: false, isJourneyComplete: false });
  setGameSpeed(1);
  setRunClock('holding', 'race');
});

describe('createRunClock', () => {
  it('waits for the whole world, then starts the camera where a headless run does', () => {
    world.swe = false;
    const clock = createRunClock(host());
    clock.frame(0);
    expect(status().state).toBe('waiting');
    expect(root.camera.position.x).toBe(50);
    world.swe = true;
    clock.frame(100);
    expect(status().state).toBe('racing');
    expect(runClockPhase()).toBe('running');
    expect(root.camera.position.toArray()).toEqual([0, 10, -10]);
    expect(root.clock.elapsedTime).toBe(0);
    expect(steps).toBe(0);
    clock.dispose();
  });

  it('takes the whole steps in the wall time, and drops what a slow machine cannot', () => {
    const clock = createRunClock(host());
    clock.frame(0);
    clock.frame(FRAME * 0.5);
    expect(steps).toBe(0);
    clock.frame(FRAME * 1.01);
    expect(steps).toBe(1);
    clock.frame(FRAME * 3.02);
    expect(steps).toBe(3);
    clock.frame(FRAME * 500);
    expect(steps).toBe(3 + RUN_CLOCK_MAX_STEPS_PER_FRAME);
    // The backlog is gone, but for the step it may still owe.
    clock.frame(FRAME * 500);
    expect(steps).toBeLessThanOrEqual(4 + RUN_CLOCK_MAX_STEPS_PER_FRAME);
    clock.dispose();
  });

  it('steps nothing while paused, and does not catch up after', () => {
    const clock = createRunClock(host());
    clock.frame(0);
    useGameStore.setState({ isPaused: true });
    clock.frame(FRAME * 100);
    expect(steps).toBe(0);
    useGameStore.setState({ isPaused: false });
    clock.frame(FRAME * 101.01);
    expect(steps).toBe(1);
    clock.dispose();
  });

  it('stops after the step that appended a segment until it has mounted', () => {
    const clock = createRunClock(host());
    onStep = (n) => {
      if (n === 2) world.settled = false;
    };
    clock.frame(0);
    clock.frame(FRAME * 5.01);
    expect(steps).toBe(2);
    clock.frame(FRAME * 7);
    expect(steps).toBe(2);
    world.settled = true;
    clock.frame(FRAME * 8.02);
    expect(steps).toBeGreaterThan(2);
    clock.dispose();
  });

  it('reports the record on the step that finishes, and gives the frame loop back', () => {
    const clock = createRunClock(host());
    onStep = (n) => {
      if (n === 4) useGameStore.setState({ isJourneyComplete: true });
    };
    clock.frame(0);
    expect(clock.frame(FRAME * 5.01)).toBe(false);
    expect(steps).toBe(4);
    expect(status()).toEqual({ state: 'finished', result: { run: 'RECORD', timeMs: Math.round(4 * FRAME), startedAt: 5_000, finishedAt: 5_000 } });
    expect(states()).toEqual(['waiting', 'ready', 'racing', 'finished']);
    expect(runClockPhase()).toBe('done');
    expect(clock.frame(FRAME * 9)).toBe(false);
    expect(steps).toBe(4);
  });

  it('is void when an assist moved during the run', () => {
    const clock = createRunClock(host());
    clock.frame(0);
    setGameSpeed(0.7);
    expect(clock.frame(FRAME * 2)).toBe(false);
    expect(status()).toEqual({ state: 'void', reason: 'settings' });
    expect(runClockPhase()).toBe('done');
  });

  it('still has its time when no record was kept', () => {
    world.record = null;
    const clock = createRunClock(host());
    onStep = () => useGameStore.setState({ isJourneyComplete: true });
    clock.frame(0);
    clock.frame(FRAME * 1.01);
    expect(status()).toMatchObject({ state: 'finished', result: { run: null, timeMs: Math.round(FRAME) } });
  });

  it('holds a ready world for a shared start, and owes the steps since it', () => {
    let at: number | null = null;
    const counted: number[] = [];
    const clock = createRunClock(host({ startAt: () => at, onStep: (n) => void counted.push(n) }));
    clock.frame(0);
    clock.frame(90_000); // however long the friend takes
    expect(states()).toEqual(['waiting', 'ready']);
    expect(root.camera.position.toArray()).toEqual([0, 10, -10]);
    at = 100_000;
    clock.frame(99_999);
    expect(steps).toBe(0);
    clock.frame(100_000 + FRAME * 2.01); // the first display frame past the start
    expect(status().state).toBe('racing');
    expect(steps).toBe(2);
    expect(counted).toEqual([1, 2]);
    clock.dispose();
    expect(status().state).toBe('none');
  });

  it('will not start late: a step taken before it, or a world that never comes up', () => {
    runSimCore().advance(1 / 60);
    createRunClock(host()).frame(0);
    expect(status()).toEqual({ state: 'void', reason: 'not-ready' });

    runSimCore().reset();
    setRunClock('holding', 'race');
    world.live = false;
    const clock = createRunClock(host());
    clock.frame(0);
    clock.frame(61_000);
    expect(status()).toEqual({ state: 'void', reason: 'not-ready' });
    expect(runClockPhase()).toBe('done');
  });
});
