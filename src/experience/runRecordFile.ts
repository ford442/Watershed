/**
 * runRecordFile.ts — the live run as a `.wsrun` (#642 A.1).
 *
 * The record's three readings of a run, each one function, so the client that writes a claim
 * and the verifier that checks it read a run the same way:
 *
 *   - `currentRunRecordBuild(sim)`  what the run ran on: ABI, the WASM binary, the sim constants;
 *   - `currentRunRecordSetup()`  what it was created with: map (and its revision), vehicle,
 *                                hour, seed, quality, the day, assists, loadout, caches;
 *   - `currentRunOutcome(…)`     what came of it: finish, splits, SWE checksums, the pose.
 *
 * `currentRunRecordFile` puts them together with the run's step log (systems/runRecord/
 * RunRecorder.ts). The page's harness calls it (`__watershedScreenshot.getRunRecord()`, through
 * harness/runRecordHarness.ts); the headless verifier calls the build and outcome readers
 * inside the run it re-simulated.
 *
 * Here, in the composition root, because a record spans the store, the run session, the SWE
 * checksum and the recorders.
 *
 * The gameplay tables' fingerprint comes in as `sim`, not from here: the page claims the
 * committed SIM_FINGERPRINT (simFingerprint.generated.ts), so its bundle never walks the tables
 * (a walk keeps every field Rollup would otherwise drop); the verifier and a headless recording
 * hash the live tables (`simFingerprint()`), which a `--set` override is in.
 */
import { BUILD_IDENTITY } from '../buildIdentity';
import { INPUT_FIXED_DT_MS } from '../input/InputFrame';
import type { MapDefinition } from '../maps/registry';
import { fnv1a32 } from '../math/hash';
import { useGameStore } from '../systems/GameState';
import { getQualityPresetNow } from '../systems/session/sessionStore';
import { getRecordedSplitChecksums, getRecordedSplits } from '../systems/ghost/SplitRecorder';
import { getActiveConditions, getActiveLaunchHour, getRunMap, getRunSession } from '../systems/journey/runSession';
import { getActiveUserRiver } from '../systems/map/userRiverSession';
import { getRunRecording } from '../systems/runRecord/RunRecorder';
import {
  buildWsRunFile,
  stepsToMs,
  type RunOutcome,
  type RunRecordBuild,
  type RunRecordSetup,
  type WsRunFile,
} from '../systems/runRecord/wsrunFile';
import { getRunAssistBits } from '../systems/settings/accessRuntime';
import { resolveLoadoutId } from '../systems/survival/loadout';
import { WASM_ABI_VERSION } from '../systems/water/wasmAbi';
import { WASM_BINARY_SHA } from '../systems/water/wasmArtifactStamp';
import { currentSweChecksum } from '../systems/water/sweChecksum';
import { canonicalJson } from '../utils/canonicalJson';
import { getProceduralBaseSeed } from '../utils/runContext';
import { wallClockEpochMs } from '../utils/wallClock';

/**
 * 8-hex FNV-1a over what the treadmill reads of a map: its level, the procedural fallback, the
 * continuation, where it starts and the biome it opens in. An edit to any of them is another river.
 */
export function mapRevisionHash(map: MapDefinition): string {
  // A level drawn from the run's seed is named by the seed and by what drew it.
  if (map.revision) return fnv1a32(map.revision).toString(16).padStart(8, '0');
  const text = canonicalJson({
    levelData: map.levelData,
    fallbackProgression: map.fallbackProgression,
    continuation: map.continuation ?? null,
    startIndex: map.startIndex,
    initialBiome: map.initialBiome,
  });
  return fnv1a32(text).toString(16).padStart(8, '0');
}

/** `sim`: the gameplay tables' fingerprint (SIM_FINGERPRINT on a page, `simFingerprint()` headless). */
export function currentRunRecordBuild(sim: string): RunRecordBuild {
  return { identity: BUILD_IDENTITY, abi: WASM_ABI_VERSION, wasm: WASM_BINARY_SHA, sim };
}

/** The active run's setup (call inside the run: the page's, or `readHeadless`). */
export function currentRunRecordSetup(): RunRecordSetup {
  const session = getRunSession();
  const game = useGameStore.getState();
  const river = getActiveUserRiver();
  return {
    mapId: session?.mapId ?? getRunMap().id,
    mapRevision: mapRevisionHash(getRunMap()),
    vehicle: game.vehicleType,
    launchHour: getActiveLaunchHour(),
    seed: getProceduralBaseSeed(),
    quality: getQualityPresetNow(),
    conditions: getActiveConditions(),
    assists: getRunAssistBits(),
    journeyMode: session?.journeyMode ?? 'single',
    loadoutId: session?.loadoutId ?? resolveLoadoutId(undefined),
    placedCacheIds: [...(session?.placedCacheIds ?? [])],
    river: river ? river.hash : null,
  };
}

export interface OutcomeReading {
  /** Steps the record holds (or the verifier stepped). */
  steps: number;
  /** Steps taken when the finish fired, or null. */
  finishStep: number | null;
  /** The vehicle body's translation now, or null. */
  pose: { x: number; y: number; z: number } | null;
}

/** What came of the active run, read off its recorders, its SWE field and its store. */
export function currentRunOutcome(reading: OutcomeReading): RunOutcome {
  const { steps, finishStep, pose } = reading;
  return {
    steps,
    finishStep,
    timeMs: finishStep === null ? null : stepsToMs(finishStep, INPUT_FIXED_DT_MS),
    splits: getRecordedSplits().map((s) => ({ segmentIndex: s.segmentIndex, tMs: s.tMs, speed: s.speed })),
    checksums: getRecordedSplitChecksums(),
    finalChecksum: currentSweChecksum(),
    pose: pose ? [pose.x, pose.y, pose.z] : null,
    wipeout: useGameStore.getState().isWipeout,
  };
}

/**
 * The active run's `.wsrun`, or null when it records none (not on the fixed clock, not started,
 * or past the record's hour: a truncated log is not the run its claim describes).
 * `commitEvery`: how many steps the caller advanced per task (the smokes' 60). `sim`: as
 * `currentRunRecordBuild`.
 */
export function currentRunRecordFile(options: {
  commitEvery: number;
  sim: string;
  pose: { x: number; y: number; z: number } | null;
}): WsRunFile | null {
  const recording = getRunRecording(useGameStore.getState().isJourneyComplete);
  if (!recording || recording.truncated) return null;
  return buildWsRunFile({
    build: currentRunRecordBuild(options.sim),
    setup: currentRunRecordSetup(),
    clock: { stepMs: INPUT_FIXED_DT_MS, commitEvery: Math.max(1, Math.floor(options.commitEvery)) },
    respawns: recording.respawns,
    steps: recording.steps,
    claim: currentRunOutcome({ steps: recording.steps.frames, finishStep: recording.finishStep, pose: options.pose }),
    recordedAt: wallClockEpochMs(),
  });
}
