/**
 * wsrunFile.ts — the `.wsrun` file: a run as something a machine can re-run (#642 A.1).
 *
 * A `.wsghost` is a run to draw: poses at 10 Hz and the input folded per 100 ms window, enough
 * to race and to replay close to the run, not to reproduce it. A `.wsrun` is a run to check:
 * every sim step's input (runStepLog.ts, encoded by runRecordCodec.ts), everything the run was
 * created with, the build it ran on, and what the recording client says came of it (`claim`).
 * `pnpm campaign --verify` re-simulates the steps headless and compares (sim/headless/verify/).
 * The two formats are separate on purpose: the ghost's pose payload and its version table
 * (GHOST_LEAGUE.md) are untouched.
 *
 * JSON, one object:
 *
 *   format     'wsrun'
 *   version    WSRUN_VERSION (a reader refuses a newer file)
 *   build      identity (BUILD_IDENTITY, informational), abi (WASM_ABI_VERSION), wasm
 *              (WASM_BINARY_SHA), sim (the gameplay tables' fingerprint: a page claims the
 *              committed SIM_FINGERPRINT, the verifier hashes the live tables — simTunables.ts)
 *   setup      map id + revision hash, vehicle, launch hour, seed, quality, conditions,
 *              assists, journey mode, loadout, placed caches, and a player river's hash
 *   clock      stepMs (the fixed step), commitEvery (how many steps React's commits trail)
 *   respawns   step indices before which the wipeout screen's respawn ran
 *   inputs     the step log, base64url(deflate(bytes))
 *   claim      RunOutcome: steps, finish step and time, splits, SWE checksums, final pose
 *   recordedAt epoch ms (informational)
 *
 * Docs: docs/reference/RUN_RECORD.md.
 */
import type { RunSplitEntry } from '../ghost/ghostCodec';
import type { QualityPreset } from '../session/sessionStore';
import type { JourneyMode, RunConditions } from '../journey/runSessionTypes';
import { isRunConditionsShape } from '../persistence/persistenceShape';
import { decodeRunSteps, encodeRunSteps } from './runRecordCodec';
import type { RunStepLog } from './runStepLog';
import { isVehicleKind, type VehicleKind } from '../../vehicles/vehicleKind';

export const WSRUN_FORMAT = 'wsrun';
export const WSRUN_VERSION = 1;
/** A `.wsrun` larger than this is not one the game wrote (an hour of mouse look deflates far below). */
export const WSRUN_MAX_CHARS = 40 * 1024 * 1024;

/** What the run ran on. `abi`, `wasm` and `sim` must match the verifier's; `identity` is a label. */
export interface RunRecordBuild {
  identity: string;
  abi: number;
  wasm: string;
  sim: string;
}

/** Everything a headless run is created with, so it starts where the recorded run started. */
export interface RunRecordSetup {
  mapId: string;
  /** Hash of the map definition the treadmill read (`mapRevisionHash`). */
  mapRevision: string;
  vehicle: VehicleKind;
  launchHour: number;
  /** The procedural base seed in force (`getProceduralBaseSeed()`). */
  seed: number;
  quality: QualityPreset;
  conditions: RunConditions;
  /** `getRunAssistBits()`; an assisted run is refused by the verifier for now. */
  assists: number;
  journeyMode: JourneyMode;
  loadoutId: string;
  placedCacheIds: string[];
  /** A player's river's content hash, or null on an authored map. */
  river: string | null;
}

export interface RunRecordClock {
  /** The fixed sim step, ms (INPUT_FIXED_DT_MS): one recorded step is one SimCore step. */
  stepMs: number;
  /**
   * React's commits (a treadmill append's collider and bed) land every this many steps. The
   * browser smokes step 60 frames per task (`stepScripted(60)`); a frame-per-task loop is 1.
   */
  commitEvery: number;
}

/** What came of a run: the claim a client writes, and what the verifier finds. */
export interface RunOutcome {
  /** Steps in the record. */
  steps: number;
  /** Steps taken when the map's finish fired (respawns do not restart this count), or null. */
  finishStep: number | null;
  /** `finishStep × stepMs`, rounded to the millisecond, or null. */
  timeMs: number | null;
  /** The splits since the last reset (a respawn restarts them, as on the page). */
  splits: RunSplitEntry[];
  /** SWE state checksum at each split (SplitRecorder), null with the field off. */
  checksums: (string | null)[];
  /** SWE state checksum after the last step, null with the field off. */
  finalChecksum: string | null;
  /** The vehicle body's translation after the last step, or null with none. */
  pose: [number, number, number] | null;
  /** The run was wiped out after its last step. */
  wipeout: boolean;
}

export interface WsRunFile {
  format: typeof WSRUN_FORMAT;
  version: number;
  build: RunRecordBuild;
  setup: RunRecordSetup;
  clock: RunRecordClock;
  respawns: number[];
  inputs: string;
  claim: RunOutcome;
  recordedAt: number;
}

export type WsRunParseResult =
  | { ok: true; file: WsRunFile; steps: RunStepLog }
  | { ok: false; reason: 'invalid_json' | 'invalid_format' | 'version_mismatch' | 'damaged_inputs'; message: string };

export function buildWsRunFile(parts: {
  build: RunRecordBuild;
  setup: RunRecordSetup;
  clock: RunRecordClock;
  respawns: readonly number[];
  steps: RunStepLog;
  claim: RunOutcome;
  recordedAt: number;
}): WsRunFile {
  return {
    format: WSRUN_FORMAT,
    version: WSRUN_VERSION,
    build: parts.build,
    setup: parts.setup,
    clock: parts.clock,
    respawns: [...parts.respawns],
    inputs: encodeRunSteps(parts.steps),
    claim: parts.claim,
    recordedAt: parts.recordedAt,
  };
}

export function exportWsRunToJson(file: WsRunFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** `ms` for `steps` fixed steps, rounded to the millisecond. */
export function stepsToMs(steps: number, stepMs: number): number {
  return Math.round(steps * stepMs);
}

// --- validation --------------------------------------------------------------

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min;
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === 'string';

function isBuild(v: unknown): v is RunRecordBuild {
  return isObject(v) && typeof v['identity'] === 'string' && isInt(v['abi']) && typeof v['wasm'] === 'string' && typeof v['sim'] === 'string';
}

const QUALITY: readonly string[] = ['low', 'medium', 'high', 'ultra'];

function isSetup(v: unknown): v is RunRecordSetup {
  return (
    isObject(v) &&
    typeof v['mapId'] === 'string' &&
    v['mapId'].length > 0 &&
    typeof v['mapRevision'] === 'string' &&
    isVehicleKind(v['vehicle']) &&
    isInt(v['launchHour']) &&
    v['launchHour'] <= 23 &&
    isFiniteNumber(v['seed']) &&
    typeof v['quality'] === 'string' &&
    QUALITY.includes(v['quality']) &&
    isRunConditionsShape(v['conditions']) &&
    isInt(v['assists']) &&
    (v['journeyMode'] === 'single' || v['journeyMode'] === 'journey') &&
    typeof v['loadoutId'] === 'string' &&
    Array.isArray(v['placedCacheIds']) &&
    v['placedCacheIds'].every((id) => typeof id === 'string') &&
    isNullableString(v['river'])
  );
}

function isClock(v: unknown): v is RunRecordClock {
  return isObject(v) && isFiniteNumber(v['stepMs']) && v['stepMs'] > 0 && isInt(v['commitEvery'], 1);
}

function isSplit(v: unknown): v is RunSplitEntry {
  return isObject(v) && isInt(v['segmentIndex'], -1_000_000) && isFiniteNumber(v['tMs']) && v['tMs'] >= 0 && isFiniteNumber(v['speed']);
}

export function isRunOutcome(v: unknown): v is RunOutcome {
  if (!isObject(v)) return false;
  const pose = v['pose'];
  return (
    isInt(v['steps']) &&
    (v['finishStep'] === null || isInt(v['finishStep'])) &&
    (v['timeMs'] === null || isFiniteNumber(v['timeMs'])) &&
    Array.isArray(v['splits']) &&
    v['splits'].every(isSplit) &&
    Array.isArray(v['checksums']) &&
    v['checksums'].every(isNullableString) &&
    isNullableString(v['finalChecksum']) &&
    (pose === null || (Array.isArray(pose) && pose.length === 3 && pose.every(isFiniteNumber))) &&
    typeof v['wipeout'] === 'boolean'
  );
}

/** Parse and validate a `.wsrun`, decoding its step log. Never throws. */
export function parseWsRun(text: string): WsRunParseResult {
  if (text.length > WSRUN_MAX_CHARS) return { ok: false, reason: 'invalid_format', message: 'The file is far larger than any run record.' };
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, reason: 'invalid_json', message: 'The file is not JSON.' };
  }
  if (!isObject(raw) || raw['format'] !== WSRUN_FORMAT) {
    return { ok: false, reason: 'invalid_format', message: 'The file is not a .wsrun.' };
  }
  if (!isInt(raw['version'], 1)) return { ok: false, reason: 'invalid_format', message: 'The file has no version.' };
  if (raw['version'] > WSRUN_VERSION) {
    return { ok: false, reason: 'version_mismatch', message: `The file is .wsrun v${raw['version']}; this build reads up to v${WSRUN_VERSION}.` };
  }
  const shapes: Array<[string, boolean]> = [
    ['build', isBuild(raw['build'])],
    ['setup', isSetup(raw['setup'])],
    ['clock', isClock(raw['clock'])],
    ['respawns', Array.isArray(raw['respawns']) && raw['respawns'].every((s) => isInt(s))],
    ['inputs', typeof raw['inputs'] === 'string'],
    ['claim', isRunOutcome(raw['claim'])],
    ['recordedAt', isFiniteNumber(raw['recordedAt'])],
  ];
  const bad = shapes.find(([, ok]) => !ok);
  if (bad) return { ok: false, reason: 'invalid_format', message: `The file's ${bad[0]} is malformed.` };
  const file = raw as unknown as WsRunFile;
  let steps: RunStepLog;
  try {
    steps = decodeRunSteps(file.inputs);
  } catch (err) {
    return { ok: false, reason: 'damaged_inputs', message: err instanceof Error ? err.message : String(err) };
  }
  if (steps.frames !== file.claim.steps) {
    return { ok: false, reason: 'invalid_format', message: `The claim says ${file.claim.steps} steps; the inputs hold ${steps.frames}.` };
  }
  for (let i = 1; i < file.respawns.length; i += 1) {
    if (file.respawns[i]! < file.respawns[i - 1]!) return { ok: false, reason: 'invalid_format', message: 'The respawns are out of order.' };
  }
  if (file.respawns.some((s) => s > steps.frames)) {
    return { ok: false, reason: 'invalid_format', message: 'A respawn lies past the last step.' };
  }
  return { ok: true, file, steps };
}

// --- comparison --------------------------------------------------------------

const fmt = (v: unknown): string => JSON.stringify(v);

/**
 * Every way `found` differs from `claim`, one line each; empty when they agree. Exact: a split
 * time, a checksum, a pose coordinate one ulp apart is a difference. Numbers compare as JSON
 * writes them — the shortest form that reads back to the same double — because the claim has
 * been through JSON, which writes -0 as 0; every other pair of doubles stays apart.
 */
export function compareRunOutcomes(claim: RunOutcome, found: RunOutcome): string[] {
  const diffs: string[] = [];
  const scalar = <K extends keyof RunOutcome>(key: K) => {
    if (fmt(claim[key]) !== fmt(found[key])) diffs.push(`${key}: claimed ${fmt(claim[key])}, verified ${fmt(found[key])}`);
  };
  scalar('steps');
  scalar('finishStep');
  scalar('timeMs');
  scalar('finalChecksum');
  scalar('wipeout');
  if (fmt(claim.pose) !== fmt(found.pose)) {
    diffs.push(`pose: claimed ${fmt(claim.pose)}, verified ${fmt(found.pose)}`);
  }
  const n = Math.max(claim.splits.length, found.splits.length);
  for (let i = 0; i < n; i += 1) {
    const a = claim.splits[i];
    const b = found.splits[i];
    const sa = a ? `segment ${a.segmentIndex} @ ${fmt(a.tMs)} ms (${fmt(a.speed)} m/s) swe ${claim.checksums[i] ?? '—'}` : 'none';
    const sb = b ? `segment ${b.segmentIndex} @ ${fmt(b.tMs)} ms (${fmt(b.speed)} m/s) swe ${found.checksums[i] ?? '—'}` : 'none';
    if (sa !== sb) diffs.push(`split ${i}: claimed ${sa}, verified ${sb}`);
  }
  return diffs;
}
