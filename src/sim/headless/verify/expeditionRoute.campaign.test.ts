/**
 * expeditionRoute.campaign.test.ts — an expedition past two forks as a `.wsrun` (#684 B).
 *
 * `verification/fixtures/input/expedition_run.json` is what the expedition smoke plays in the page
 * (`pnpm test:input-smoke:expedition`), and its page record verifies here. The committed record
 * proves the same bits on another CPU, generator included (the cross-arch CI job). The record has
 * no field for the forks: which channels the verifier runs down is what the runner's own steps make
 * of them, so a run steered the other way is another river.
 *
 * The script is the racer's own run. After a change that moves it: `EXPEDITION_ROUTE_WRITE=1 pnpm
 * test:campaign expeditionRoute`, then `pnpm campaign --record-route --write`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { currentRunRecordFile } from '../../../experience/runRecordFile';
import { simFingerprint } from '../../../experience/simTunables';
import { getExpeditionView, type ReachTaken } from '../../../systems/expedition/expeditionRun';
import { exportWsRunToJson } from '../../../systems/runRecord/wsrunFile';
import { createHeadlessRun } from '../createHeadlessRun';
import { createNamedPilot } from '../pilots/registry';
import { runUntil } from '../pilots/runUntil';
import { respawnHeadless } from '../respawnHeadless';
import { recordScript, scriptText, type ScriptRow } from '../scriptRecorder';
import { readHeadless, scriptedHeadlessInput, stepHeadless } from '../stepHeadless';
import { COMMIT_EVERY, ROUTES, recordRoute } from './recordRoute';
import { verifyRunText } from './verifyRun';

const WRITE = process.env['EXPEDITION_ROUTE_WRITE'] === '1';
const { script, record, options, frames } = ROUTES.expedition;
const file = (path: string): string => fileURLToPath(new URL(`../../../../verification/fixtures/${path}`, import.meta.url));
const read = (path: string): string => readFileSync(file(path), 'utf8');
/** Right down the drop, then left. */
const TAKEN = [
  { depth: 1, channel: 0, character: 'long' },
  { depth: 2, channel: 1, character: 'steep' },
  { depth: 3, channel: 0, character: 'long' },
];

describe('the expedition route', () => {
  it('goes right and then left, and records the committed run', async () => {
    if (WRITE) {
      const run = await createHeadlessRun(options);
      const rows: ScriptRow[] = [];
      stepHeadless(run, frames, recordScript(createNamedPilot('racer', run), 'keyboard-mouse', rows), { commitEvery: COMMIT_EVERY });
      run.dispose();
      writeFileSync(file(`input/${script}.json`), scriptText('keyboard-mouse', rows));
    }
    let taken: ReachTaken[] = [];
    const { text } = await recordRoute('expedition', JSON.parse(read(`input/${script}.json`)), undefined, (run) => {
      taken = getExpeditionView(run.ctx.run).reaches;
    });
    expect(taken).toMatchObject(TAKEN);
    if (!WRITE) expect(text.trim()).toBe(read(`runs/${record}.wsrun`).trim());
  });

  it('is verified from the committed record, forks and all', async () => {
    const result = await verifyRunText(read(`runs/${record}.wsrun`));
    expect(result.reasons).toEqual([]);
    expect(result.verdict).toBe('verified');
    expect(result.expedition).toEqual(TAKEN);
  });

  it('is verified to its end, when the reserves run out', async () => {
    // Nobody at the controls: the river takes the runner where it does, until warmth or time is gone.
    const run = await createHeadlessRun({ ...options, recordRun: true });
    const idle = scriptedHeadlessInput({ version: 1, dtMs: 1000 / 60, frames: [[0, 0, 0, 0, 0, 0]] });
    while (!run.finish && run.clock.frame < 60 * 600) {
      const { stop } = runUntil(run, idle, { maxFrames: 60 * 600, commitEvery: COMMIT_EVERY });
      if (stop === 'wipeout') respawnHeadless(run);
    }
    const file = readHeadless(run, () => currentRunRecordFile({ commitEvery: COMMIT_EVERY, pose: run.body.translation(), sim: simFingerprint() }));
    run.dispose();
    expect(file!.claim.finishStep).not.toBeNull();
    const result = await verifyRunText(exportWsRunToJson(file!));
    expect(result.reasons).toEqual([]);
    expect(result.verified!.finishStep).toBe(file!.claim.finishStep);
  });
});
