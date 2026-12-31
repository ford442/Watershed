/**
 * recordRoute.ts — the committed runs every CPU must re-simulate to the bit (#657 D.3, E; #684).
 *
 * Each is an input smoke's script (`verification/fixtures/input/`), recorded headless:
 *  - `lumber`: a runner who hits floating logs and breaks a trestle plank, so its outcome hangs on
 *    dynamic bodies, not on the floor alone;
 *  - `expedition`: a river the generator draws, run past two forks, right and then left, so what the
 *    verifier rebuilds hangs on the generator's arithmetic and on where the runner crossed.
 * `pnpm campaign --record-route --write` commits their records to `verification/fixtures/runs/`;
 * the cross-arch CI job re-simulates those files on x64 and arm64.
 *
 * Headless only (scripts/check-dependency-direction.mjs).
 */
import { gameEvents, type TrestleBreakDetail } from '../../../systems/events/GameEvents';
import { currentRunRecordFile } from '../../../experience/runRecordFile';
import { simFingerprint } from '../../../experience/simTunables';
import { parseInputScript } from '../../../input/sources/ScriptedSource';
import { exportWsRunToJson } from '../../../systems/runRecord/wsrunFile';
import type { WatershedNativeModule } from '../../../systems/water/wasmAbi';
import { expeditionLaunch } from '../../../systems/expedition/channelPlan';
import { createHeadlessRun, type HeadlessRun, type HeadlessRunOptions } from '../createHeadlessRun';
import { readHeadless, scriptedHeadlessInput, stepHeadless } from '../stepHeadless';

/** The input smoke's cadence: React commits between `stepScripted(60)` tasks. */
export const COMMIT_EVERY = 60;

interface Route {
  /** File names under verification/fixtures/: `input/<script>.json`, `runs/<record>.wsrun`. */
  script: string;
  record: string;
  options: HeadlessRunOptions;
  frames: number;
}

/** The expedition route's river: its second reach is a steep one under a dam, on the right. */
const EXPEDITION_SEED = 3;

export type RouteName = 'lumber' | 'expedition';

export const ROUTES: Readonly<Record<RouteName, Route>> = {
  // 110 s: past the break in segment 10 and the split into segment 11.
  lumber: { script: 'lumber_trestle_run', record: 'lumber_trestle', options: { mapId: 'lumber', quality: 'medium' }, frames: 6600 },
  // 200 s: past the second fork and into the third reach.
  expedition: {
    script: 'expedition_run',
    record: 'expedition_forks',
    options: { mapId: 'expedition', seed: EXPEDITION_SEED, ...expeditionLaunch(EXPEDITION_SEED), vehicle: 'runner', quality: 'medium' },
    frames: 12_000,
  },
};

export interface RouteRecording {
  text: string;
  /** Every plank the route broke. */
  breaks: TrestleBreakDetail[];
}

/** Step route `name` by its `script` and return its record. `onBatch` runs after each second. */
export async function recordRoute(
  name: RouteName,
  script: unknown,
  native?: WatershedNativeModule,
  onBatch?: (run: HeadlessRun) => void,
): Promise<RouteRecording> {
  const { options, frames } = ROUTES[name];
  const run = await createHeadlessRun({ ...options, recordRun: true, ...(native ? { native } : {}) });
  const breaks: TrestleBreakDetail[] = [];
  const off = gameEvents.on('trestleBreak', (event) => breaks.push({ ...event }));
  try {
    const input = scriptedHeadlessInput(parseInputScript(script));
    for (let f = 0; f < frames; f += COMMIT_EVERY) {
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
