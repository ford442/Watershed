/**
 * recordRoute.ts — the collision route's `.wsrun`, recorded headless (#657 D.3, E).
 *
 * The route is the lumber input smoke's script (`verification/fixtures/input/lumber_trestle_run.json`):
 * a runner who hits floating logs and breaks a trestle plank, so its outcome hangs on dynamic
 * bodies, not on the floor alone. `pnpm campaign --record-route --write` commits its record to
 * `verification/fixtures/runs/`; the cross-arch CI job re-simulates that file on x64 and arm64.
 *
 * Headless only (scripts/check-dependency-direction.mjs).
 */
import { gameEvents, type TrestleBreakDetail } from '../../../systems/events/GameEvents';
import { currentRunRecordFile } from '../../../experience/runRecordFile';
import { simFingerprint } from '../../../experience/simTunables';
import { parseInputScript } from '../../../input/sources/ScriptedSource';
import { exportWsRunToJson } from '../../../systems/runRecord/wsrunFile';
import type { WatershedNativeModule } from '../../../systems/water/wasmAbi';
import { createHeadlessRun, type HeadlessRun } from '../createHeadlessRun';
import { readHeadless, scriptedHeadlessInput, stepHeadless } from '../stepHeadless';

/** The input smoke's cadence: React commits between `stepScripted(60)` tasks. */
const COMMIT_EVERY = 60;
/** 110 s: past the break in segment 10 and the split into segment 11. */
export const ROUTE_FRAMES = 6600;

export interface RouteRecording {
  text: string;
  /** Every plank the route broke. */
  breaks: TrestleBreakDetail[];
}

/** Step the lumber route for `ROUTE_FRAMES` and return its record. `onBatch` runs after each second. */
export async function recordRoute(script: unknown, native?: WatershedNativeModule, onBatch?: (run: HeadlessRun) => void): Promise<RouteRecording> {
  const run = await createHeadlessRun({ mapId: 'lumber', quality: 'medium', recordRun: true, ...(native ? { native } : {}) });
  const breaks: TrestleBreakDetail[] = [];
  const off = gameEvents.on('trestleBreak', (event) => breaks.push({ ...event }));
  try {
    const input = scriptedHeadlessInput(parseInputScript(script));
    for (let f = 0; f < ROUTE_FRAMES; f += COMMIT_EVERY) {
      stepHeadless(run, COMMIT_EVERY, input, { commitEvery: COMMIT_EVERY });
      onBatch?.(run);
    }
    const file = readHeadless(run, () => currentRunRecordFile({ commitEvery: COMMIT_EVERY, pose: run.body.translation(), sim: simFingerprint() }));
    if (!file) throw new Error('the route kept no record');
    // Informational fields, pinned so a re-record without a change writes the same bytes.
    return { text: exportWsRunToJson({ ...file, build: { ...file.build, identity: 'headless' }, recordedAt: 0 }), breaks };
  } finally {
    off();
    run.dispose();
  }
}
