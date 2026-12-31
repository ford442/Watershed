/**
 * collisionRoute.campaign.test.ts — a run whose outcome hangs on dynamic bodies (#657 D.3, E).
 *
 * The lumber smoke's script, headless: the runner rides into floating logs, then breaks a trestle
 * plank. `pnpm test:input-smoke:lumber` proves the page's `.wsrun` of the same script verifies
 * here; the committed record proves the other half, the same bits on another CPU (the cross-arch
 * CI job verifies it on x64 and arm64). A change that moves the run re-records it:
 * `pnpm campaign --record-route --write` (`--baselines --write` does it too).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { recordRoute } from './recordRoute';
import { verifyRunText } from './verifyRun';
import { DEBRIS_STATE_STRIDE } from '../../../physics/levelWorld/levelBodies';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../../verification/fixtures/${path}`, import.meta.url)), 'utf8');

describe('the lumber collision route', () => {
  it('shoves floating logs, breaks a trestle plank, and records the committed run', async () => {
    const speeds: number[] = [];
    let nearest = Infinity;
    const { text, breaks } = await recordRoute('lumber', JSON.parse(read('input/lumber_trestle_run.json')), undefined, (run) => {
      const states = run.level.debrisStates();
      if (!states) return;
      const at = run.body.translation();
      for (let o = 0; o < states.length; o += DEBRIS_STATE_STRIDE) {
        const gap = Math.hypot(states[o + 2]! - at.x, states[o + 3]! - at.y, states[o + 4]! - at.z);
        if (gap < nearest) nearest = gap;
        speeds.push(Math.hypot(states[o + 9]!, states[o + 10]!, states[o + 11]!));
      }
    });
    expect(nearest).toBeLessThan(2);
    expect(Math.max(...speeds)).toBeGreaterThan(1);
    expect(breaks[0]).toMatchObject({ segmentIndex: 10, plankIndex: 0 });
    expect(breaks[0]!.impactSpeed).toBeGreaterThan(10);
    expect(text.trim()).toBe(read('runs/lumber_trestle.wsrun').trim());
  });

  it('is verified from the committed record', async () => {
    const result = await verifyRunText(read('runs/lumber_trestle.wsrun'));
    expect(result.reasons).toEqual([]);
    expect(result.verdict).toBe('verified');
  });
});
