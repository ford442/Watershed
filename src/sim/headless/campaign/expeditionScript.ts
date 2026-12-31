/**
 * expeditionScript.ts — a long expedition as an input script for the page (#684): what
 * `verification/perf_trace_expedition.mjs` plays for its twenty minutes.
 *
 * Recorded when it is needed, not committed: a run this long moves with any change to the sim. The
 * page plays it a second at a time and respawns after the second a wipeout falls in, as the
 * recording does here, so the two are the same run: `marks` and the depth are what the page must
 * come to.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { runEvents } from '../../../systems/events/GameEvents';
import { expeditionLaunch } from '../../../systems/expedition/channelPlan';
import { getExpeditionView } from '../../../systems/expedition/expeditionRun';
import { runGameStore } from '../../../systems/GameState';
import type { WatershedNativeModule } from '../../../systems/water/wasmAbi';
import { createHeadlessRun } from '../createHeadlessRun';
import { createNamedPilot } from '../pilots/registry';
import { respawnHeadless } from '../respawnHeadless';
import { recordScript, scriptText, type ScriptRow } from '../scriptRecorder';
import { stepHeadless } from '../stepHeadless';

export interface ExpeditionScript {
  seed: number;
  quality: 'low';
  /** Seconds of it, and the wipeouts in them. */
  seconds: number;
  wipeouts: number;
  depth: number;
  /** Where the runner is after each minute: a page that is anywhere else is on another run. */
  marks: Array<{ s: number; x: number; y: number; z: number }>;
  /** The input script, as its file's text. */
  script: string;
}

/** `seconds` of the racer on river `seed`; throws when its reserves end the run before that. */
export async function recordExpeditionScript(seed: number, seconds: number, native: WatershedNativeModule): Promise<ExpeditionScript> {
  const run = await createHeadlessRun({ mapId: 'expedition', seed, ...expeditionLaunch(seed), vehicle: 'runner', quality: 'low', native });
  const rows: ScriptRow[] = [];
  const input = recordScript(createNamedPilot('racer', run), 'keyboard-mouse', rows);
  const game = () => runGameStore(run.ctx.run).hook.getState();
  let ended = false;
  runEvents(run.ctx.run).on('expedition-view', () => {
    ended ||= getExpeditionView(run.ctx.run).over !== null;
  });
  let wipeouts = 0;
  const marks: ExpeditionScript['marks'] = [];
  for (let s = 0; s < seconds; s += 1) {
    // The page's cadence: React mounts what the frames queued once a second (stepHeadless.ts).
    stepHeadless(run, 60, input, { commitEvery: 60 });
    if (ended) throw new Error(`river ${seed}: the racer's run ended after ${s + 1} s, at depth ${getExpeditionView(run.ctx.run).depth}`);
    if (game().isWipeout) {
      respawnHeadless(run);
      wipeouts += 1;
    }
    if ((s + 1) % 60 === 0) {
      const { x, y, z } = run.body.translation();
      marks.push({ s: s + 1, x, y, z });
    }
  }
  const { depth } = getExpeditionView(run.ctx.run);
  run.dispose();
  return { seed, quality: 'low', seconds, wipeouts, depth, marks, script: scriptText('keyboard-mouse', rows) };
}
