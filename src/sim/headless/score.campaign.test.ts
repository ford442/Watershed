/**
 * score.campaign.test.ts — one run has one score (#682): a scripted run per vehicle, headless, is
 * worth what the page's HUD says it is. The numbers in verification/fixtures/headless/score_pins.json
 * are the page's (`pnpm test:input-smoke` steps the same scripts in Chromium and holds it to them).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseInputScript } from '../../input/sources/ScriptedSource';
import type { MapRegistryId } from '../../maps/registry';
import type { QualityPreset } from '../../systems/session/sessionStore';
import { runGameStore } from '../../systems/GameState';
import { VEHICLE_KINDS, type VehicleKind } from '../../vehicles/vehicleKind';
import { createHeadlessRun } from './createHeadlessRun';
import { scriptedHeadlessInput, stepHeadless } from './stepHeadless';

interface ScorePin {
  map: MapRegistryId;
  vehicle: VehicleKind;
  quality: QualityPreset;
  script: string;
  seconds: number;
  score: number;
}

const read = (name: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../../verification/fixtures/${name}`, import.meta.url)), 'utf8'));
const { pins } = read('headless/score_pins.json') as { pins: ScorePin[] };

describe('the score of a scripted run', () => {
  it('is pinned for every vehicle', () => {
    expect(new Set(pins.map((pin) => pin.vehicle))).toEqual(new Set(VEHICLE_KINDS));
  });

  it.each(pins)('$vehicle, $map, $script: the page’s', async ({ map, vehicle, quality, script, seconds, score }) => {
    const run = await createHeadlessRun({ mapId: map, vehicle, quality });
    try {
      const input = scriptedHeadlessInput(parseInputScript(read(`input/${script}`)));
      // The page's cadence: a second at a time, its React commits between them.
      for (let s = 0; s < seconds; s += 1) stepHeadless(run, 60, input, { commitEvery: 60 });
      expect(runGameStore(run.ctx.run).hook.getState().score).toBe(score);
    } finally {
      run.dispose();
    }
  });
});
