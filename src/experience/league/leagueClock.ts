/**
 * leagueClock.ts — a player's run on the fixed clock, in real time (#660 C).
 *
 * A `.wsrun` can only be re-simulated when one frame was one sim step: a real-time page runs 0..5
 * steps on whatever delta the display gave it, its water a worker's step or two behind. A league
 * run is stepped by this instead of by R3F's own loop (`frameloop="never"`, input/fixedClock.ts):
 *
 *   - wall time (× the game-speed assist) fills an accumulator; each display frame takes the whole
 *     steps in it, at most LEAGUE_MAX_STEPS_PER_FRAME, and only the last one draws. A machine that
 *     cannot keep up runs in slow motion: it drops time, never a step;
 *   - every step is committed before the next (R3F's `flushSync`), and while a segment the
 *     treadmill appended is still mounting (treadmillSettled.ts), no step is taken. That is the
 *     verifier's `commitEvery: 1`: an append is solid on the step after the one that made it;
 *   - a pause takes no steps, so it is not in the record at all;
 *   - the first step waits for the whole world: the body, the water, the hazards, the treadmill;
 *   - on the step that finishes, the record is written and the page's own loop takes over again.
 *
 * What it plays is what a player gets: the same step, mouse and keys. What it costs them is
 * smoothness on a display that is not 60 Hz or a machine that is slow (RUN_RECORD.md).
 */
import type { RootState } from '@react-three/fiber';
import { INPUT_FIXED_DT_MS } from '../../input/InputFrame';
import { leagueClockHoldsFrames, setLeagueClockPhase } from '../../input/fixedClock';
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
import type { LeagueRunToSend } from '../../systems/league/submitQueue';
import { isSweSettled } from '../../systems/water/WaterForceRegistry';
import { currentRunRecordFile } from '../runRecordFile';
import { SIM_FINGERPRINT } from '../simFingerprint.generated';
import type { VehicleRigidBodyRef } from '../types';
import { setLeagueRunStatus, type LeagueVoid } from './leagueRunStatus';
import { isTreadmillSettled } from './treadmillSettled';

/** The most steps one display frame takes: SIM_MAX_SUBSTEPS, the page's own limit. */
export const LEAGUE_MAX_STEPS_PER_FRAME = 5;
/** A world that is not ready to start by then is not coming (a chunk or the wasm failed to load). */
const READY_TIMEOUT_MS = 60_000;
/** The boot Canvas's camera position (boot/RendererBoot.tsx): where a headless run's starts too. */
const CAMERA_START = [0, 10, -10] as const;

export interface LeagueClockHost {
  getRoot: () => RootState;
  getBody: () => VehicleRigidBodyRef | null;
  /** R3F's `flushSync`: `fn`, then every React update it made, committed. */
  flush: (fn: () => void) => void;
  /** This device's clock, epoch ms. */
  epochMs: () => number;
  /** The run finished with a record: queue it for the league. Returns its queue id, or null. */
  submit: (run: Omit<LeagueRunToSend, 'river'>) => string | null;
}

export interface LeagueClock {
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

export function createLeagueClock(host: LeagueClockHost): LeagueClock {
  const clock: FixedStepClock = { simTimeSec: 0 };
  let phase: 'waiting' | 'racing' | 'over' = 'waiting';
  let held: HeldSetup | null = null;
  let startedAt = 0;
  let waitingSince: number | null = null;
  let last = 0;
  /** Sim ms owed: under one step, but for what a single display frame brings. */
  let owed = 0;

  // The run has begun (Start ran initRunSession) and has not stepped: its record starts here.
  armRunRecording(true);
  installRunRecorder();
  setLeagueRunStatus({ state: 'waiting' });

  const end = () => {
    phase = 'over';
    stopRunRecording();
    if (leagueClockHoldsFrames()) setLeagueClockPhase('done');
  };
  const voidRun = (reason: LeagueVoid) => {
    end();
    setLeagueRunStatus({ state: 'void', reason });
  };

  const finish = () => {
    const at = host.getBody()?.translation() ?? null;
    const file = currentRunRecordFile({ commitEvery: 1, sim: SIM_FINGERPRINT, pose: at && { x: at.x, y: at.y, z: at.z } });
    const steps = file?.claim.finishStep ?? null;
    if (!file || steps === null) {
      voidRun('no-record');
      return;
    }
    end();
    const queued = host.submit({
      run: exportWsRunToJson(file),
      timeMs: stepsToMs(steps, INPUT_FIXED_DT_MS),
      startedAt,
      finishedAt: host.epochMs(),
    });
    setLeagueRunStatus({ state: 'finished', queued });
  };

  const isReady = (): boolean =>
    host.getRoot().frameloop === 'never' &&
    isScriptedRunLive(host.getBody()) &&
    isSweSettled() &&
    isHazardRuntimeSettled() &&
    isLessonRuntimeSettled() &&
    isTreadmillSettled() &&
    !useGameStore.getState().isPaused;

  const start = (now: number) => {
    // A frame of the page's own loop got in first: the run did not start where a headless one does.
    if (runSimCore().ctx.stepIndex !== 0) {
      voidRun('not-ready');
      return;
    }
    const { camera, clock: r3f } = host.getRoot();
    // Where a new run's camera starts, looking downstream: the last run may have left it anywhere.
    camera.position.set(...CAMERA_START);
    camera.quaternion.identity();
    camera.updateMatrixWorld();
    r3f.elapsedTime = 0;
    held = holdSetup();
    startedAt = host.epochMs();
    last = now;
    phase = 'racing';
    setLeagueClockPhase('running');
    setLeagueRunStatus({ state: 'racing' });
  };

  /** One step, committed. False ends this display frame's steps. */
  const step = (advance: () => void): boolean => {
    host.flush(advance);
    if (useGameStore.getState().isJourneyComplete) {
      finish();
      return false;
    }
    return isTreadmillSettled();
  };

  return {
    frame(now) {
      if (phase === 'over') return false;
      if (phase === 'waiting') {
        waitingSince ??= now;
        if (isReady()) start(now);
        else if (now - waitingSince > READY_TIMEOUT_MS && !useGameStore.getState().isPaused) voidRun('not-ready');
        return true;
      }
      const passed = Math.max(0, now - last);
      last = now;
      if (useGameStore.getState().isPaused || !isTreadmillSettled()) return true;
      if (!held || setupMoved(held)) {
        voidRun('settings');
        return false;
      }
      owed += passed * held.assists.gameSpeed;
      const steps = Math.min(Math.floor(owed / INPUT_FIXED_DT_MS), LEAGUE_MAX_STEPS_PER_FRAME);
      owed = Math.min(owed - steps * INPUT_FIXED_DT_MS, INPUT_FIXED_DT_MS);
      if (steps > 0) stepRootFrames(host.getRoot, steps, clock, step);
      return phase === 'racing';
    },
    dispose() {
      if (phase === 'over') return;
      end();
      setLeagueRunStatus({ state: 'none' });
    },
  };
}
