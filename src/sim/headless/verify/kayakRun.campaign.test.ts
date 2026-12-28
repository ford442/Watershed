/**
 * kayakRun.campaign.test.ts — a kayak run is a verifiable run (#659): a pilot's stretch of the
 * meander records a `.wsrun`, and re-simulating its inputs lands on the same claim.
 */
import { describe, expect, it } from 'vitest';
import { currentRunRecordFile } from '../../../experience/runRecordFile';
import { simFingerprint } from '../../../experience/simTunables';
import { exportWsRunToJson } from '../../../systems/runRecord/wsrunFile';
import { createHeadlessRun } from '../createHeadlessRun';
import { createNamedPilot } from '../pilots/registry';
import { readHeadless, stepHeadless } from '../stepHeadless';
import { verifyRunText } from './verifyRun';

/** 60 s: past the lead-in and into the rock gardens. */
const SECONDS = 60;
const COMMIT_EVERY = 60;

describe('a kayak run record', () => {
  it('is verified headless', async () => {
    const run = await createHeadlessRun({ mapId: 'meander', quality: 'medium', vehicle: 'kayak', recordRun: true });
    let text: string;
    try {
      const pilot = createNamedPilot('racer', run);
      for (let s = 0; s < SECONDS; s += 1) stepHeadless(run, COMMIT_EVERY, pilot, { commitEvery: COMMIT_EVERY });
      const file = readHeadless(run, () =>
        currentRunRecordFile({ commitEvery: COMMIT_EVERY, pose: run.body.translation(), sim: simFingerprint() }),
      );
      expect(file?.setup.vehicle).toBe('kayak');
      text = exportWsRunToJson(file!);
    } finally {
      run.dispose();
    }
    const result = await verifyRunText(text);
    expect(result.reasons).toEqual([]);
    expect(result.verdict).toBe('verified');
  });
});
