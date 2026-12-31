/**
 * screenshotApi.ts — `window.__watershedScreenshot`, the headless harnesses'
 * handle on a run (#521 C2): teleports, the scripted stepper and its readiness,
 * splits / checksums / the ghost file / the `.wsrun` record, and the per-frame telemetry the
 * verification/*.mjs scripts compare.
 *
 * Fetched by `useScreenshotApi` only on a `?screenshot=1` page, so a player's
 * entry chunk carries none of it. Every member runs synchronously when called,
 * exactly as it did inline in useExperienceWorld: `stepScripted(n)` advances n
 * sim frames before it returns.
 */
import type { RefObject } from 'react';
import { PLAYER_SPAWN } from '../constants/game';
import { getRecordedSplitChecksums, getRecordedSplits } from '../systems/ghost/SplitRecorder';
import { getCurrentGhostPayload, getGhostElapsedMs } from '../systems/ghost/GhostRecorder';
import { exportGhostToJson } from '../systems/ghost/ghostExport';
import { lazyModule } from '../utils/lazyModule';
import { getRecordedHazardLog } from '../systems/hazards/hazardLog';
import { getRecordedVehicleEvents } from '../vehicles/vehicleModeRun';
import { isHazardRuntimeSettled } from '../systems/hazards/hazardSimSystem';
import { isLessonRuntimeSettled } from '../systems/lessons/lessonSimSystem';
import { getLessonTally } from '../systems/lessons/lessonRun';
import { currentRunFairness } from '../systems/ghost/raceFairness';
import { runDigest } from '../sim/core/runDigest';
import { getBrowserRun } from '../sim/core/runScope';
import { runEvents } from '../systems/events/GameEvents';
import { isTreadmillSettled } from '../experience/runClock/treadmillSettled';
import { inputHub } from '../input/InputHub';
import { setAaTierHold } from '../components/postProcessing/postFrameParams';
import { getScriptedSimTimeSec, isScriptedRunLive, stepScripted } from '../input/scriptedRun';
import { getSweReadiness, isSweSettled, isWaterForceSystemActive } from '../systems/water/WaterForceRegistry';
import { resolveActiveEnvelope } from '../vehicles/RunnerVehicle/hooks/runnerAirControl';
import { useGameStore, type GameStore } from '../systems/GameState';
import { followRun } from '../systems/session/RunStoreBridge';
import { useSessionStore } from '../systems/session/sessionStore';
import { getProceduralBaseSeed } from '../utils/runContext';
import { getActiveConditions, getRunMap } from '../systems/journey/runSession';
import type { TrackManagerRef } from '../components/TrackManager';
import type { MapRegistryId } from '../maps/registry';
import type { VehicleRigidBodyRef } from '../experience/types';
import { queryParam } from '../config/queryFlags';

/** What the API reads from the world hook — the values as of the render that installed it. */
export interface ScreenshotApiContext {
  vehicleRef: RefObject<VehicleRigidBodyRef | null>;
  trackManagerRef: RefObject<TrackManagerRef | null>;
  spawnPoints: GameStore['spawnPoints'];
  currentSegmentIndex: GameStore['currentSegmentIndex'];
  /** The active default map's first segment. */
  mapStartIndex: number;
  setCurrentSegmentIndex: GameStore['setCurrentSegmentIndex'];
  setRespawnSegmentIndex: GameStore['setRespawnSegmentIndex'];
}

/**
 * The `.wsrun` writer (#642 A): its own chunk, off the precache. Fetched as this chunk loads, with
 * the world, before the run's first step: the recorder starts the run's record as it installs
 * (RunRecorder.ts). A harness steps only once the API is up, which is after this fetch began.
 */
const runRecordHarness = lazyModule(() => import('./runRecordHarness'));
let recorderInstalled = false;
runRecordHarness.load().then(
  (m) => {
    m.installRunRecorder();
    recorderInstalled = true;
  },
  (error: unknown) => console.warn('[screenshotApi] run record chunk failed to load', error),
);

/** What broke this run (`trestleBreak`), for a smoke to assert a scripted collision really happened. */
// run-state: session — the page holds one run; cleared with it
const planksBroken: Array<{ segmentIndex: number; plankIndex: number; tMs: number }> = [];
followRun((run) => {
  const offs = [
    runEvents(run).on('trestleBreak', ({ segmentIndex, plankIndex }) => {
      planksBroken.push({ segmentIndex, plankIndex, tMs: getGhostElapsedMs() });
    }),
    runEvents(run).on('watershed-run-reset', () => {
      planksBroken.length = 0;
    }),
  ];
  return () => offs.forEach((off) => off());
});

/** Publish the API on `window`; returns the uninstall. */
export function installScreenshotApi({
  vehicleRef,
  trackManagerRef,
  spawnPoints,
  currentSegmentIndex,
  mapStartIndex,
  setCurrentSegmentIndex,
  setRespawnSegmentIndex,
}: ScreenshotApiContext): () => void {
  const api: NonNullable<Window['__watershedScreenshot']> = {
    teleportToZ: (z: number, y: number = PLAYER_SPAWN.position[1] as number) => {
      if (!vehicleRef.current) return false;
      vehicleRef.current.setTranslation({ x: 0, y, z }, true);
      vehicleRef.current.setLinvel({ x: 0, y: 0, z: 0 }, true);
      vehicleRef.current.setAngvel({ x: 0, y: 0, z: 0 }, true);
      return true;
    },
    teleportToSegment: (segmentIndex: number) => {
      if (!vehicleRef.current) return false;

      const spawn = spawnPoints[segmentIndex];
      const targetPosition = spawn
        ? { x: spawn.x, y: spawn.y + 1.5, z: spawn.z }
        : { x: 0, y: PLAYER_SPAWN.position[1], z: -segmentIndex * 95 };

      const previousIndex = currentSegmentIndex ?? mapStartIndex;
      const targetIndex = Math.max(0, Math.floor(segmentIndex));

      vehicleRef.current.setTranslation(targetPosition, true);
      vehicleRef.current.setLinvel({ x: 0, y: 0, z: 0 }, true);
      vehicleRef.current.setAngvel({ x: 0, y: 0, z: 0 }, true);

      setCurrentSegmentIndex(targetIndex);
      setRespawnSegmentIndex(targetIndex);

      if (trackManagerRef.current?.synthesizeSegmentEnter) {
        const startIdx = Math.max(previousIndex + 1, mapStartIndex);
        for (let i = startIdx; i <= targetIndex; i += 1) {
          trackManagerRef.current.synthesizeSegmentEnter(i);
        }
      }

      return true;
    },
    getSpawnPoints: () => ({ ...spawnPoints }),
    advanceTreadmill: () => trackManagerRef.current?.appendSegmentForHarness() ?? false,
    setQuality: (quality) => useSessionStore.getState().setSettings({ quality }),
    setAaTierHold: (frames) => setAaTierHold(frames),
    setRenderScale: (scale) => useSessionStore.getState().setRenderScale(scale),
    getRenderScale: () => useSessionStore.getState().renderScale,
    stepScripted: (n: number) => stepScripted(n),
    // Also wait for the SWE field to settle (a grid, or a definitive TS
    // fallback): forces sample a different field before and after, so a run
    // that went live mid-load would depend on how long the load took.
    isScriptedReady: () =>
      inputHub.hasSource('scripted') &&
      isScriptedRunLive(vehicleRef.current) &&
      isSweSettled() &&
      // A map's hazards are a lazy chunk (#522 A): frame 0 waits for it, so a
      // replay never steps a hazard a frame later than the run it replays.
      isHazardRuntimeSettled() &&
      // And a taught map's lessons (systems/lessons), for the same reason.
      isLessonRuntimeSettled() &&
      // So is the run recorder (#642 A): frame 0 waits for it, so the record holds every step.
      recorderInstalled,
    // After a `stepScripted`: React has mounted what those frames appended (a harness that steps on
    // sooner has segments a second later than a headless run does).
    isTreadmillSettled: () => isTreadmillSettled(),
    getScriptedReadiness: () => ({
      scripted: inputHub.hasSource('scripted'),
      live: isScriptedRunLive(vehicleRef.current),
      swe: getSweReadiness(),
      sweActive: isWaterForceSystemActive(),
      hazards: isHazardRuntimeSettled(),
      lessons: isLessonRuntimeSettled(),
      recorder: recorderInstalled,
    }),
    getRunDigest: () => runDigest(getBrowserRun()),
    getSplits: () => getRecordedSplits(),
    getSplitChecksums: () => getRecordedSplitChecksums(),
    getGhostFile: () => {
      const payload = getCurrentGhostPayload();
      if (!payload) return null;
      const mapId = getRunMap().id;
      return exportGhostToJson(
        mapId,
        getGhostElapsedMs(),
        payload,
        getRecordedSplits(),
        currentRunFairness(mapId as MapRegistryId),
        {
          seed: getProceduralBaseSeed(),
          vehicle: useGameStore.getState().vehicleType,
          conditions: getActiveConditions(),
          hazards: getRecordedHazardLog(),
          vehicleEvents: getRecordedVehicleEvents(),
        },
      );
    },
    getRunRecord: (commitEvery = 60) => {
      // Not loaded: the recorder never installed, so this run has no record.
      const recorder = runRecordHarness.get();
      if (!recorder) return null;
      // The smokes step `stepScripted(60)` per task: React commits land every 60 steps (wsrunFile.ts).
      const t = vehicleRef.current?.translation();
      return recorder.runRecordText(commitEvery, t ? { x: t.x, y: t.y, z: t.z } : null);
    },
    getHazardLog: () => getRecordedHazardLog(),
    getPlanksBroken: () => [...planksBroken],
    getLessonTally: () => getLessonTally(),
    getVehicleEvents: () => getRecordedVehicleEvents(),
    getScriptedTelemetry: () => {
      const body = vehicleRef.current;
      const t = body?.translation();
      const game = useGameStore.getState();
      const stats = inputHub.getTickStats();
      const envelope = t ? resolveActiveEnvelope(t) : null;
      return {
        pos: t ? { x: t.x, y: t.y, z: t.z } : null,
        speed: game.currentSpeed,
        segmentIndex: game.currentSegmentIndex,
        isWipeout: game.isWipeout,
        score: game.score,
        envelope: envelope ? { segmentIndex: envelope.segmentIndex, yMin: envelope.yMin, yMax: envelope.yMax } : null,
        simTimeSec: getScriptedSimTimeSec(),
        ghostElapsedMs: getGhostElapsedMs(),
        hubTickMeanMs: stats.meanMs,
        hubTicks: stats.ticks,
        input: (() => {
          const f = inputHub.readFrame();
          return { source: f.source, moveX: f.moveX, moveY: f.moveY, lookDX: f.lookDX, lookDY: f.lookDY, buttons: f.buttons, frameIdx: f.frameIdx };
        })(),
      };
    },
  };

  window.__watershedScreenshot = api;
  // A Director page (`?director=<ghost>`) is a harness page: it steps the run through this
  // API and starts from the same frame 0 (`isScriptedReady`). Its stage is one lazy chunk,
  // off the precache plan; a reinstall only hands it the current vehicle ref and API.
  if (queryParam('director') !== null) {
    void import('../director/DirectorStage').then((m) => m.startDirectorStage(vehicleRef, api.isScriptedReady));
  }
  return () => {
    delete window.__watershedScreenshot;
  };
}
