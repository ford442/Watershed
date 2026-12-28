/**
 * browserPins.campaign.test.ts — the other maps against the page (#577 B.2).
 *
 * The meander has a frame-by-frame pin (headless.campaign.test.ts). Here the same scripted input
 * (verification/fixtures/input/meander_run.json) runs on the other maps the page was recorded on,
 * and the run must read the page's own numbers (verification/fixtures/headless/browser_pins.json):
 * splits, SWE checksums and the final pose, all `===`. Until #657 the level was built twice, by the
 * page and by the harness: hydro's pose was only within 10 cm, and glacial and lumber were unpinned.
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
  splits: Array<[number, number]>;
  checksums: string[];
  pos: [number, number, number];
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
      expect([p.x, p.y, p.z]).toEqual(pin.pos);
    });
  }
});
