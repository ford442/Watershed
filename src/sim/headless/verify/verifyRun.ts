/**
 * verifyRun.ts — re-simulate a `.wsrun` and check its claim (#642 A.2).
 *
 * The record says what the run was created with (map, vehicle, hour, seed, quality, the day,
 * loadout, caches), every step's input and camera, where the wipeout screen's respawn ran, and
 * what the client says came of it. Here a headless run is created the same way, stepped through
 * the same inputs on the same commit cadence, respawned at the same steps, and read with the
 * same function the client read its claim with (`currentRunOutcome`). Then the two outcomes are
 * compared exactly: steps, finish step and time, every split's segment / time / speed / SWE
 * checksum, the final SWE checksum, the final pose to the bit, the wipeout flag.
 *
 * Verdicts:
 *   - verified  the re-simulation is the claim;
 *   - mismatch  it is not (`reasons` lists each difference);
 *   - refused   the record cannot be checked here: another ABI, WASM binary or set of sim
 *               constants (a different build: the league keeps its own N–1 for those), an
 *               unknown map or a different revision of it, a player river whose level was not
 *               handed in (`options.river`) or is not the one named, assist bits this build does
 *               not know, a campaign journey, a clock that is not the fixed step, or a damaged file.
 *
 * An assisted run is replayed under its assists (#660 B): the bits are set for the whole run, as
 * the page's run clock holds them. Game speed changes how fast steps are fed, never a step.
 *
 * `pnpm campaign --verify <file.wsrun>` prints this; runRecord.campaign.test.ts holds it to
 * recordings made here.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { INPUT_FIXED_DT_MS } from '../../../input/InputFrame';
import { getMapDefinition, isMapRegistryId } from '../../../maps/registry';
import { currentRunOutcome, currentRunRecordBuild, mapRevisionHash } from '../../../experience/runRecordFile';
import { simFingerprint } from '../../../experience/simTunables';
import {
  compareRunOutcomes,
  parseWsRun,
  type RunOutcome,
  type RunRecordBuild,
  type WsRunFile,
} from '../../../systems/runRecord/wsrunFile';
import type { RunStepLog } from '../../../systems/runRecord/runStepLog';
import { getExpeditionView, type ReachTaken } from '../../../systems/expedition/expeditionRun';
import { normalizeWeatherScript } from '../../../systems/weather/weatherScript';
import type { WatershedNativeModule } from '../../../systems/water/wasmAbi';
import { telemetryNowMs } from '../../../utils/wallClock';
import { assistsFromBits, sanitizeAssistBits } from '../../../systems/settings/access';
import { getLiveAssists, setLiveAssists } from '../../../systems/settings/accessRuntime';
import { runGameStore } from '../../../systems/GameState';
import { userRiverMapDefinition, type UserRiver } from '../../../systems/map/userRiverSession';
import { createHeadlessRun, type HeadlessRun } from '../createHeadlessRun';
import { respawnHeadless } from '../respawnHeadless';
import { readHeadless, stepHeadless } from '../stepHeadless';
import { recordedHeadlessInput } from './recordedInput';

export type RunVerdict = 'verified' | 'mismatch' | 'refused';

export interface RunVerification {
  verdict: RunVerdict;
  /** Refusal reasons, or one line per difference; empty when verified. */
  reasons: string[];
  /** The record's setup and claim (null when the file did not parse). */
  file: WsRunFile | null;
  /** What the re-simulation found (null when refused). */
  verified: RunOutcome | null;
  /**
   * The re-simulated run's score after its last step (null when refused). Not in the claim: the page's
   * own number is what `pnpm test:input-smoke` holds it to (#682).
   */
  score: number | null;
  /**
   * An expedition's reaches as the re-simulation took them (#684); null on any other run. The record
   * has no field for the forks: they are what its steps come to.
   */
  expedition: Array<Pick<ReachTaken, 'depth' | 'channel' | 'character'>> | null;
  /** The build the verifier runs. */
  verifier: RunRecordBuild;
  /** Wall time of the re-simulation, ms (0 when refused). */
  wallMs: number;
}

export interface VerifyOptions {
  /** The WASM module, when the caller holds one (a campaign worker); else loaded from disk. */
  native?: WatershedNativeModule;
  /** The player river the record names (`setup.river` is its content hash); it does not ride the record. */
  river?: UserRiver;
  /** Called once, right after the step the re-simulation finishes on (the league exports the ghost there). */
  onFinish?: (run: HeadlessRun) => void;
}

/** Why `file` cannot be verified on this build, one line each; empty when it can. */
export function refusalsFor(file: WsRunFile, here: RunRecordBuild, river?: UserRiver): string[] {
  const out: string[] = [];
  const { build, setup, clock } = file;
  if (build.abi !== here.abi) out.push(`WASM ABI ${build.abi}, this verifier runs ${here.abi}`);
  if (build.wasm !== here.wasm) out.push(`WASM binary ${build.wasm}, this verifier runs ${here.wasm}`);
  if (build.sim !== here.sim) out.push(`sim constants ${build.sim}, this verifier's are ${here.sim}`);
  if (clock.stepMs !== INPUT_FIXED_DT_MS) out.push(`a ${clock.stepMs} ms step, not the fixed ${INPUT_FIXED_DT_MS} ms`);
  if (setup.river !== null && !river) out.push(`a player river (${setup.river}): its level does not ride the record`);
  if (river && river.hash !== setup.river) out.push(`the river handed in is ${river.hash}, the record's is ${setup.river ?? 'an authored map'}`);
  if (sanitizeAssistBits(setup.assists) !== setup.assists) out.push(`assists ${setup.assists}: bits this build does not know`);
  if (setup.journeyMode !== 'single') out.push(`a ${setup.journeyMode} run: only single-map runs are verified`);
  if (!isMapRegistryId(setup.mapId)) {
    out.push(`unknown map '${setup.mapId}'`);
  } else {
    const revision = mapRevisionHash(river ? userRiverMapDefinition(river, setup.mapId) : getMapDefinition(setup.mapId));
    if (revision !== setup.mapRevision) out.push(`map '${setup.mapId}' revision ${setup.mapRevision}, this build's is ${revision}`);
  }
  return out;
}

/** Re-simulate a parsed record. */
export async function verifyRunRecord(file: WsRunFile, steps: RunStepLog, options: VerifyOptions = {}): Promise<RunVerification> {
  const verifier = currentRunRecordBuild(simFingerprint());
  const refusals = refusalsFor(file, verifier, options.river);
  if (refusals.length > 0) return { verdict: 'refused', reasons: refusals, file, verified: null, score: null, expedition: null, verifier, wallMs: 0 };
  const { setup } = file;
  const mapId = setup.mapId;
  if (!isMapRegistryId(mapId)) throw new Error('unreachable: refusalsFor checks the map');

  const started = telemetryNowMs();
  // Process-wide (a page has one player), so set for this run and put back; before the run
  // begins, so its sticky bits are the record's.
  const assistsBefore = { ...getLiveAssists() };
  setLiveAssists(assistsFromBits(setup.assists));
  let run: HeadlessRun | null = null;
  try {
    run = await createHeadlessRun({
      mapId,
      vehicle: setup.vehicle,
      launchHour: setup.launchHour,
      seed: setup.seed,
      quality: setup.quality,
      conditions: { ...setup.conditions, weatherScript: normalizeWeatherScript(setup.conditions.weatherScript) },
      loadoutId: setup.loadoutId,
      placedCacheIds: setup.placedCacheIds,
      ...(options.native ? { native: options.native } : {}),
      ...(options.river ? { river: options.river } : {}),
    });
    const body = run.body;
    const input = recordedHeadlessInput(steps);
    const stepOptions = { commitEvery: file.clock.commitEvery };
    const respawns = file.respawns;
    let nextRespawn = 0;
    let finishStep: number | null = null;
    for (let k = 0; k < steps.frames; k += 1) {
      while (nextRespawn < respawns.length && respawns[nextRespawn] === k) {
        respawnHeadless(run);
        nextRespawn += 1;
      }
      stepHeadless(run, 1, input, stepOptions);
      if (finishStep === null && run.finish) {
        finishStep = k + 1;
        options.onFinish?.(run);
      }
    }
    // A respawn after the last step still moved the body and restarted the splits.
    while (nextRespawn < respawns.length) {
      respawnHeadless(run);
      nextRespawn += 1;
    }
    const verified = readHeadless(run, () =>
      currentRunOutcome({ steps: steps.frames, finishStep, pose: body.translation() }),
    );
    const diffs = compareRunOutcomes(file.claim, verified);
    return {
      verdict: diffs.length === 0 ? 'verified' : 'mismatch',
      reasons: diffs,
      file,
      verified,
      score: runGameStore(run.ctx.run).hook.getState().score,
      expedition: reachesOf(run),
      verifier,
      wallMs: Math.round(telemetryNowMs() - started),
    };
  } finally {
    run?.dispose();
    setLiveAssists(assistsBefore);
  }
}

function reachesOf(run: HeadlessRun): RunVerification['expedition'] {
  const { seed, reaches } = getExpeditionView(run.ctx.run);
  return seed === null ? null : reaches.map(({ depth, channel, character }) => ({ depth, channel, character }));
}

/** Parse a `.wsrun`'s text and verify it; a file that does not parse is refused. */
export async function verifyRunText(text: string, options: VerifyOptions = {}): Promise<RunVerification> {
  const parsed = parseWsRun(text);
  if (!parsed.ok) {
    return { verdict: 'refused', reasons: [`${parsed.reason}: ${parsed.message}`], file: null, verified: null, score: null, expedition: null, verifier: currentRunRecordBuild(simFingerprint()), wallMs: 0 };
  }
  return verifyRunRecord(parsed.file, parsed.steps, options);
}
