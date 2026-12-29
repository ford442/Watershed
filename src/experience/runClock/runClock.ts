/**
 * runClock.ts — a player's run on the fixed clock, in real time (#660 C, #671).
 *
 * A `.wsrun` can only be re-simulated when one frame was one sim step: a real-time page runs 0..5
 * steps on whatever delta the display gave it, its water a worker's step or two behind. A clocked
 * run is stepped by this instead of by R3F's own loop (`frameloop="never"`, input/fixedClock.ts):
 *
 *   - wall time (× the game-speed assist) fills an accumulator; each display frame takes the whole
 *     steps in it, at most RUN_CLOCK_MAX_STEPS_PER_FRAME, and only the last one draws. A machine
 *     that cannot keep up runs in slow motion: it drops time, never a step;
 *   - every step is committed before the next (R3F's `flushSync`), and while a segment the
 *     treadmill appended is still mounting (treadmillSettled.ts), no step is taken. That is the
 *     verifier's `commitEvery: 1`: an append is solid on the step after the one that made it;
 *   - a pause takes no steps, so it is not in the record at all;
 *   - the first step waits for the whole world: the body, the water, the hazards, the treadmill.
 *     A race then waits for its shared start (`startAt`) as well;
 *   - on the step that finishes, the record is written and the page's own loop takes over again.
 *
 * What it plays is what a player gets: the same step, mouse and keys. What it costs them is
 * smoothness on a display that is not 60 Hz or a machine that is slow (RUN_RECORD.md).
 *
 * It knows neither the league nor a race: the league submits what it reports
 * (experience/league/LeagueClock.tsx), a race sends it to the other player (src/race/RaceStage.tsx).
 */
import type { RootState } from '@react-three/fiber';
import { INPUT_FIXED_DT_MS } from '../../input/InputFrame';
import { runClockHoldsFrames, setRunClock } from '../../input/fixedClock';
import { isScriptedRunLive, stepRootFrames, type FixedStepClock } from '../../input/scriptedRun';
import { runSimCore } from '../../sim/core/SimCore';
import { useGameStore } from '../../systems/GameState';
import { isHazardRuntimeSettled } from '../../systems/hazards/hazardSimSystem';
import { isLessonRuntimeSettled } from '../../systems/lessons/lessonSimSystem';
import { armRunRecording, installRunRecorder, stopRunRecording } from '../../systems/runRecord/RunRecorder';
import { exportWsRunToJson, stepsToMs } from '../../systems/runRecord/wsrunFile';
import { getQualityPresetNow } from '../../systems/session/sessionStore';
import { getLiveAssists } from '../../systems/settings/accessRuntime';
import type { AssistSettings } from '../../systems/settings/access';
import { isSweSettled } from '../../systems/water/WaterForceRegistry';
import { currentRunRecordFile } from '../runRecordFile';
import { SIM_FINGERPRINT } from '../simFingerprint.generated';
import type { VehicleRigidBodyRef } from '../types';
import { isTreadmillSettled } from './treadmillSettled';

/** The most steps one display frame takes: SIM_MAX_SUBSTEPS, the page's own limit. */
export const RUN_CLOCK_MAX_STEPS_PER_FRAME = 5;
/** A world that is not ready to start by then is not coming (a chunk or the wasm failed to load). */
const READY_TIMEOUT_MS = 60_000;
/** The boot Canvas's camera position (boot/RendererBoot.tsx): where a headless run's starts too. */
const CAMERA_START = [0, 10, -10] as const;

/** Why a clocked run ended without a time that can be checked. */
export type RunVoid =
  /** Quality or an assist changed after the first step: the record holds one setup. */
  | 'settings'
  /** The world never came up in a state the run could start from. */
  | 'not-ready';

export interface ClockedRunResult {
  /** The `.wsrun`; null when none was kept (past RUN_RECORD_MAX_FRAMES). */
  run: string | null;
  /** Steps taken when the finish fired × the step: the run's time, pauses not in it. */
  timeMs: number;
  /** This device's clock at the first step and the last, epoch ms. */
  startedAt: number;
  finishedAt: number;
}

export type RunClockStatus =
  | { state: 'waiting' }
  /** The world is up: the first step waits only for `startAt`. */
  | { state: 'ready' }
  | { state: 'racing' }
  | { state: 'finished'; result: ClockedRunResult }
  | { state: 'void'; reason: RunVoid }
  /** Left before it was over (quit, restart). */
  | { state: 'none' };

export interface RunClockHost {
  getRoot: () => RootState;
  getBody: () => VehicleRigidBodyRef | null;
  /** R3F's `flushSync`: `fn`, then every React update it made, committed. */
  flush: (fn: () => void) => void;
  /** This device's clock, epoch ms. */
  epochMs: () => number;
  /** Every change of state, once each. */
  report: (status: RunClockStatus) => void;
  /** When the first step is due, on `frame`'s clock; null while nobody knows. Absent: as soon as the world is ready. */
  startAt?: (() => number | null) | undefined;
  /** After each committed step, `steps` counting it. */
  onStep?: ((steps: number) => void) | undefined;
}

export interface RunClock {
  /** One display frame at `now` (ms, monotonic). False once the run is over: stop calling. */
  frame(now: number): boolean;
  /** The world is going away (quit, restart). */
  dispose(): void;
}

/** What a record's setup holds that the player can still change while the run is on. */
interface HeldSetup {
  quality: string;
  assists: AssistSettings;
}

const holdSetup = (): HeldSetup => ({ quality: getQualityPresetNow(), assists: { ...getLiveAssists() } });

function setupMoved(held: HeldSetup): boolean {
  if (getQualityPresetNow() !== held.quality) return true;
  const now = getLiveAssists();
  return (Object.keys(held.assists) as (keyof AssistSettings)[]).some((key) => now[key] !== held.assists[key]);
}

export function createRunClock(host: RunClockHost): RunClock {
  const clock: FixedStepClock = { simTimeSec: 0 };
  let phase: 'waiting' | 'ready' | 'racing' | 'over' = 'waiting';
  let held: HeldSetup | null = null;
  let startedAt = 0;
  let waitingSince: number | null = null;
  let last = 0;
  let taken = 0;
  /** Sim ms owed: under one step, but for what a single display frame brings. */
  let owed = 0;

  // The run has begun (Start ran initRunSession) and has not stepped: its record starts here.
  armRunRecording(true);
  installRunRecorder();
  host.report({ state: 'waiting' });

  const end = () => {
    phase = 'over';
    stopRunRecording();
    if (runClockHoldsFrames()) setRunClock('done');
  };
  const voidRun = (reason: RunVoid) => {
    end();
    host.report({ state: 'void', reason });
  };

  const finish = () => {
    const at = host.getBody()?.translation() ?? null;
    const file = currentRunRecordFile({ commitEvery: 1, sim: SIM_FINGERPRINT, pose: at && { x: at.x, y: at.y, z: at.z } });
    const steps = file?.claim.finishStep ?? null;
    end();
    const kept = file !== null && steps !== null;
    host.report({
      state: 'finished',
      result: {
        run: kept ? exportWsRunToJson(file) : null,
        timeMs: stepsToMs(kept ? steps : taken, INPUT_FIXED_DT_MS),
        startedAt,
        finishedAt: host.epochMs(),
      },
    });
  };

  const isReady = (): boolean =>
    host.getRoot().frameloop === 'never' &&
    isScriptedRunLive(host.getBody()) &&
    isSweSettled() &&
    isHazardRuntimeSettled() &&
    isLessonRuntimeSettled() &&
    isTreadmillSettled() &&
    !useGameStore.getState().isPaused;

  /** Where a new run's camera starts, looking downstream: the last run may have left it anywhere. */
  const placeCamera = () => {
    const { camera } = host.getRoot();
    camera.position.set(...CAMERA_START);
    camera.quaternion.identity();
    camera.updateMatrixWorld();
  };

  const start = (at: number) => {
    // A frame of the page's own loop got in first: the run did not start where a headless one does.
    if (runSimCore().ctx.stepIndex !== 0) {
      voidRun('not-ready');
      return;
    }
    placeCamera();
    host.getRoot().clock.elapsedTime = 0;
    held = holdSetup();
    startedAt = host.epochMs();
    last = at;
    phase = 'racing';
    setRunClock('running');
    host.report({ state: 'racing' });
  };

  /** When the first step was due, once it is; null while the world (or a shared start) is still ahead. */
  const readyToStart = (now: number): number | null => {
    waitingSince ??= now;
    if (!isReady()) {
      if (phase === 'waiting' && now - waitingSince > READY_TIMEOUT_MS && !useGameStore.getState().isPaused) voidRun('not-ready');
      return null;
    }
    if (phase === 'waiting') {
      phase = 'ready';
      placeCamera();
      host.report({ state: 'ready' });
    }
    if (!host.startAt) return now;
    const at = host.startAt();
    return at !== null && now >= at ? at : null;
  };

  /** One step, committed. False ends this display frame's steps. */
  const step = (advance: () => void): boolean => {
    host.flush(advance);
    taken += 1;
    host.onStep?.(taken);
    if (useGameStore.getState().isJourneyComplete) {
      finish();
      return false;
    }
    return isTreadmillSettled();
  };

  return {
    frame(now) {
      if (phase === 'over') return false;
      if (phase !== 'racing') {
        const at = readyToStart(now);
        if (at !== null) start(at);
        // A shared start this frame came after: the steps since it are owed now, not next frame.
        if (at === null || at === now) return true;
      }
      if (phase !== 'racing') return true;
      const passed = Math.max(0, now - last);
      last = now;
      if (useGameStore.getState().isPaused || !isTreadmillSettled()) return true;
      if (!held || setupMoved(held)) {
        voidRun('settings');
        return false;
      }
      owed += passed * held.assists.gameSpeed;
      const steps = Math.min(Math.floor(owed / INPUT_FIXED_DT_MS), RUN_CLOCK_MAX_STEPS_PER_FRAME);
      owed = Math.min(owed - steps * INPUT_FIXED_DT_MS, INPUT_FIXED_DT_MS);
      if (steps > 0) stepRootFrames(host.getRoot, steps, clock, step);
      return phase === 'racing';
    },
    dispose() {
      if (phase === 'over') return;
      end();
      host.report({ state: 'none' });
    },
  };
}
