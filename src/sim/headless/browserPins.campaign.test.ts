/**
 * browserPins.campaign.test.ts — the other maps against the page (#577 B.2).
 *
 * The meander has a frame-by-frame pin (headless.campaign.test.ts). Here the same scripted input
 * (verification/fixtures/input/meander_run.json) runs on the other maps the page was recorded on,
 * and the run must read the page's own numbers (verification/fixtures/headless/browser_pins.json):
 *
 *   - delta (the runner): splits, SWE checksums and the final pose, all `===`;
 *   - hydro: splits and SWE checksums `===`; the pose within 10 cm (the dam's set-piece colliders
 *     settle the runner apart, with the same water: a centimetre when the script crossed into
 *     segment 1 standing on the pond safety floor, 9 cm since that absolute-y floor went (#617 A)
 *     and the script spends its 40 s in segment 0).
 *
 * Glacial and lumber are not pinned: their SWE water parts from the page's (glacial's checksum at
 * segment 2, lumber's stage at frame 450, as the first water front reaches the runner). BALANCE.md,
 * "What it does not cover yet".
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseInputScript } from '../../input/sources/ScriptedSource';
import type { MapRegistryId } from '../../maps/registry';
import { getRecordedSplitChecksums, getRecordedSplits } from '../../systems/ghost/SplitRecorder';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';
import { scriptedHeadlessInput, stepHeadless } from './stepHeadless';

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../verification/fixtures/${name}`, import.meta.url));

interface Pin {
  exact: boolean;
  splits: Array<[number, number]>;
  checksums: string[];
  pos: [number, number | null, number | null];
}

const pins = (JSON.parse(readFileSync(fixture('headless/browser_pins.json'), 'utf8')) as { pins: Record<string, Pin> }).pins;
const script = JSON.parse(readFileSync(fixture('input/meander_run.json'), 'utf8')) as unknown;

let live: HeadlessRun | null = null;
afterEach(() => {
  live?.dispose();
  live = null;
});

describe('browser pins', () => {
  for (const [map, pin] of Object.entries(pins)) {
    it(`${map}: the scripted run reads the page's splits and SWE checksums`, async () => {
      live = await createHeadlessRun({ mapId: map as MapRegistryId, quality: 'medium', vehicle: 'runner' });
      const input = scriptedHeadlessInput(parseInputScript(script));
      // As the page was stepped: a second at a time, until the segment-3 split or 40 s.
      for (let s = 0; s < 40; s += 1) {
        stepHeadless(live, 60, input, { commitEvery: 60 });
        if (getRecordedSplits().some((split) => split.segmentIndex >= 3)) break;
      }
      expect(getRecordedSplits().map((split) => [split.segmentIndex, split.tMs])).toEqual(pin.splits);
      expect(getRecordedSplitChecksums()).toEqual(pin.checksums);
      const p = live.body.translation();
      if (pin.exact) expect([p.x, p.y, p.z]).toEqual(pin.pos);
      else expect(Math.abs(p.x - pin.pos[0])).toBeLessThan(0.1);
    });
  }
});
