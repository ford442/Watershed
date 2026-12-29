/// <reference lib="webworker" />
/**
 * verifyRiver.worker.ts — Verify river (#611 B): the headless campaign harness
 * (src/sim/headless, #556 B) run on the Workshop's draft in a worker, with the
 * novice pilot — SimCore, Rapier, the shipped WASM and the treadmill, exactly
 * what `pnpm campaign` runs in Node, so a river that verifies here plays the
 * same on the page. One run per worker: the page makes a fresh worker for each
 * Verify and terminates it with the result, which frees the WASM heap and the
 * Rapier world with it.
 *
 * The only app module that imports the harness (scripts/check-dependency-direction.mjs
 * names it). Its chunk is opt-in: never precached (scripts/precache-plan.mjs).
 */
import { runReport, type RunReport } from '../../sim/headless/report/runReport';
import { loadWatershedNativeWithRetry } from '../../systems/water/wasmLoader';
import { createUserRiver } from '../../systems/map/userRiverSession';
import type { LevelData } from '../../systems/map/MapSystem.types';
import type { VerifyReply, VerifyRequest, VerifyResult } from './verifyTypes';

/** The backing map a Workshop test run uses too: its fallback progression and the runner. */
const BACKING_MAP = 'meander';
/** Sim frames before Verify gives up on a run (6⅔ sim minutes: a 50-segment river is about 4). */
const MAX_FRAMES = 24_000;
const WASM_TIMEOUT_MS = 30_000;

function toResult(report: RunReport): VerifyResult {
  return {
    finished: report.finished,
    stop: report.stop,
    timeSec: report.timeSec,
    finishSegment: report.finishSegment,
    furthestSegment: report.furthestSegment,
    deaths: report.deaths.map((d) => ({ segmentIndex: d.segmentIndex, cause: d.cause, tSec: d.tSec })),
    deathsBySegment: report.deathsBySegment,
    hazards: { activated: report.hazards.activated, hits: report.hazards.hits, survived: report.hazards.survived },
    trace: report.trace ?? { legs: [], deaths: [], end: [0, 0, 0, 0] },
    ...(report.lessons ? { lessons: report.lessons } : {}),
    steps: report.steps,
    wallMs: report.wallMs,
  };
}

const post = (reply: VerifyReply) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(reply);

self.onmessage = async (event: MessageEvent<VerifyRequest>) => {
  const request = event.data;
  if (request?.type !== 'verify') return;
  try {
    const native = await loadWatershedNativeWithRetry(request.assets, WASM_TIMEOUT_MS);
    const river = createUserRiver('workshop-verify', request.level as LevelData);
    const report = await runReport({ map: BACKING_MAP, pilot: 'novice', river, maxFrames: MAX_FRAMES, tracePath: true }, native);
    post({ type: 'result', result: toResult(report) });
  } catch (error) {
    post({ type: 'error', error: error instanceof Error ? error.message : String(error) });
  }
};
