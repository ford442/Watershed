/**
 * meanderRuler.campaign.test.ts — the whole meander, split by split (#681).
 *
 * The scripted pins (headless / browser pins) stop at segment 3, far short of the set-pieces at
 * 14 and 23–30. These are full runs through them: every split time and every SWE state checksum
 * from the start to the finish, recorded before set-pieces moved from segment numbers into map
 * data. Making them data-driven must not move the meander by a frame.
 *
 * Re-record only for a change that is meant to move the meander: `MEANDER_RULER=write`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { getRecordedSplitChecksums, getRecordedSplits } from '../../systems/ghost/SplitRecorder';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';
import { createNamedPilot, type PilotName } from './pilots/registry';
import { runUntil } from './pilots/runUntil';
import { REPORT_DEFAULTS } from './report/runReport';
import { readHeadless } from './stepHeadless';
import type { VehicleKind } from '../../vehicles/vehicleKind';

const PIN_FILE = fileURLToPath(new URL('../../../verification/fixtures/headless/meander_ruler.json', import.meta.url));

interface RulerPin {
  splits: Array<[segmentIndex: number, tMs: number]>;
  checksums: Array<string | null>;
  /** Where the body was at the end of the run. */
  pos: [number, number, number];
}

/** The two vehicles the meander has baselines for: a raft does not get down it. */
const RUNS: ReadonlyArray<{ name: string; vehicle: VehicleKind; pilot: PilotName }> = [
  { name: 'runner racer', vehicle: 'runner', pilot: 'racer' },
  { name: 'runner cautious', vehicle: 'runner', pilot: 'cautious' },
  { name: 'kayak racer', vehicle: 'kayak', pilot: 'racer' },
];

const writing = process.env['MEANDER_RULER'] === 'write';
const written: Record<string, RulerPin> = {};
const pins = writing ? {} : (JSON.parse(readFileSync(PIN_FILE, 'utf8')) as { pins: Record<string, RulerPin> }).pins;

let live: HeadlessRun | null = null;
afterEach(() => {
  live?.dispose();
  live = null;
});

describe('the meander, start to finish', () => {
  for (const { name, vehicle, pilot } of RUNS) {
    it(`${name}: splits, water checksums and final pose`, async () => {
      // The campaign's own day, so a run here is a baseline's run.
      const { launchHour, conditions, quality, maxFrames } = REPORT_DEFAULTS;
      const run = await createHeadlessRun({ mapId: 'meander', launchHour, conditions, quality, vehicle });
      live = run;
      expect(runUntil(run, createNamedPilot(pilot, run), { maxFrames }).stop).toBe('finished');
      const got: RulerPin = readHeadless(run, () => {
        const p = run.body.translation();
        return {
          splits: getRecordedSplits().map((s) => [s.segmentIndex, s.tMs] as [number, number]),
          checksums: getRecordedSplitChecksums(),
          pos: [p.x, p.y, p.z],
        };
      });
      if (writing) {
        written[name] = got;
        writeFileSync(PIN_FILE, `${JSON.stringify({ pins: written })}\n`);
        return;
      }
      expect(got).toEqual(pins[name]);
    });
  }
});
