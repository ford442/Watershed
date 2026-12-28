/**
 * The league clock's own rules, over a fake root: what it waits for, how many steps a display
 * frame takes, and how a run ends. That such a run verifies is `pnpm test:league-smoke`'s.
 */
import * as THREE from 'three';
import type { RootState } from '@react-three/fiber';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ live: true, swe: true, hazards: true, settled: true, record: { claim: { finishStep: 4 } } as unknown }));
vi.mock('../../config/league', () => ({ LEAGUE_URL: 'https://league.test' }));
vi.mock('../../input/scriptedRun', async (original) => ({ ...(await original<object>()), isScriptedRunLive: () => world.live }));
vi.mock('../../systems/water/WaterForceRegistry', async (original) => ({ ...(await original<object>()), isSweSettled: () => world.swe }));
vi.mock('../../systems/hazards/hazardSimSystem', async (original) => ({ ...(await original<object>()), isHazardRuntimeSettled: () => world.hazards }));
vi.mock('./treadmillSettled', () => ({ isTreadmillSettled: () => world.settled }));
vi.mock('../runRecordFile', () => ({ currentRunRecordFile: vi.fn(() => world.record) }));
vi.mock('../../systems/runRecord/wsrunFile', async (original) => ({ ...(await original<object>()), exportWsRunToJson: () => 'RECORD' }));

import { INPUT_FIXED_DT_MS } from '../../input/InputFrame';
import { leagueClockPhase, setLeagueClockPhase } from '../../input/fixedClock';
import { runSimCore } from '../../sim/core/SimCore';
import { useGameStore } from '../../systems/GameState';
import { NO_ASSISTS } from '../../systems/settings/access';
import { setLiveAssists } from '../../systems/settings/accessRuntime';
import { LEAGUE_MAX_STEPS_PER_FRAME, createLeagueClock, type LeagueClockHost } from './leagueClock';
import { getLeagueRunStatus } from './leagueRunStatus';

const FRAME = INPUT_FIXED_DT_MS;
const setGameSpeed = (gameSpeed: number) => setLiveAssists({ ...NO_ASSISTS, gameSpeed });
let root: { frameloop: string; camera: THREE.PerspectiveCamera; clock: { elapsedTime: number }; gl: { render: () => void }; advance: (t: number) => void };
let steps: number;
/** Runs inside the step it names (1-based). */
let onStep: (n: number) => void;
const submit = vi.fn(() => 'queued-1' as string | null);

function host(): LeagueClockHost {
  return {
    getRoot: () => root as unknown as RootState,
    getBody: () => ({ translation: () => ({ x: 1, y: 2, z: 3 }) }) as never,
    flush: (fn) => fn(),
    epochMs: () => 5_000,
    submit,
  };
}

beforeEach(() => {
  Object.assign(world, { live: true, swe: true, hazards: true, settled: true, record: { claim: { finishStep: 4 } } });
  steps = 0;
  onStep = () => {};
  submit.mockClear();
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
  setLeagueClockPhase('holding');
});

describe('createLeagueClock', () => {
  it('waits for the whole world, then starts the camera where a headless run does', () => {
    world.swe = false;
    const clock = createLeagueClock(host());
    clock.frame(0);
    expect(getLeagueRunStatus().state).toBe('waiting');
    expect(root.camera.position.x).toBe(50);
    world.swe = true;
    clock.frame(100);
    expect(getLeagueRunStatus().state).toBe('racing');
    expect(leagueClockPhase()).toBe('running');
    expect(root.camera.position.toArray()).toEqual([0, 10, -10]);
    expect(root.clock.elapsedTime).toBe(0);
    expect(steps).toBe(0);
    clock.dispose();
  });

  it('takes the whole steps in the wall time, and drops what a slow machine cannot', () => {
    const clock = createLeagueClock(host());
    clock.frame(0);
    clock.frame(FRAME * 0.5);
    expect(steps).toBe(0);
    clock.frame(FRAME * 1.01);
    expect(steps).toBe(1);
    clock.frame(FRAME * 3.02);
    expect(steps).toBe(3);
    clock.frame(FRAME * 500);
    expect(steps).toBe(3 + LEAGUE_MAX_STEPS_PER_FRAME);
    // The backlog is gone, but for the step it may still owe.
    clock.frame(FRAME * 500);
    expect(steps).toBeLessThanOrEqual(4 + LEAGUE_MAX_STEPS_PER_FRAME);
    clock.dispose();
  });

  it('steps nothing while paused, and does not catch up after', () => {
    const clock = createLeagueClock(host());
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
    const clock = createLeagueClock(host());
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

  it('submits the record on the step that finishes, and gives the frame loop back', () => {
    const clock = createLeagueClock(host());
    onStep = (n) => {
      if (n === 4) useGameStore.setState({ isJourneyComplete: true });
    };
    clock.frame(0);
    expect(clock.frame(FRAME * 5.01)).toBe(false);
    expect(steps).toBe(4);
    expect(submit).toHaveBeenCalledWith({ run: 'RECORD', timeMs: Math.round(4 * FRAME), startedAt: 5_000, finishedAt: 5_000 });
    expect(getLeagueRunStatus()).toEqual({ state: 'finished', queued: 'queued-1' });
    expect(leagueClockPhase()).toBe('done');
    expect(clock.frame(FRAME * 9)).toBe(false);
    expect(steps).toBe(4);
  });

  it('sends nothing when an assist moved during the run, or no record was kept', () => {
    const moved = createLeagueClock(host());
    moved.frame(0);
    setGameSpeed(0.7);
    expect(moved.frame(FRAME * 2)).toBe(false);
    expect(getLeagueRunStatus()).toEqual({ state: 'void', reason: 'settings' });

    setGameSpeed(1);
    setLeagueClockPhase('holding');
    world.record = null;
    const unrecorded = createLeagueClock(host());
    onStep = () => useGameStore.setState({ isJourneyComplete: true });
    unrecorded.frame(0);
    unrecorded.frame(FRAME * 1.01);
    expect(getLeagueRunStatus()).toEqual({ state: 'void', reason: 'no-record' });
    expect(submit).not.toHaveBeenCalled();
  });

  it('will not start late: a step taken before it, or a world that never comes up', () => {
    runSimCore().advance(1 / 60);
    createLeagueClock(host()).frame(0);
    expect(getLeagueRunStatus()).toEqual({ state: 'void', reason: 'not-ready' });

    runSimCore().reset();
    setLeagueClockPhase('holding');
    world.live = false;
    const clock = createLeagueClock(host());
    clock.frame(0);
    clock.frame(61_000);
    expect(getLeagueRunStatus()).toEqual({ state: 'void', reason: 'not-ready' });
    expect(leagueClockPhase()).toBe('done');
  });
});
