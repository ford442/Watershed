import { describe, expect, it } from 'vitest';
import { applyTunables } from '../sim/headless/report/tunables';
import { SIM_FINGERPRINT } from './simFingerprint.generated';
import { simFingerprint } from './simTunables';

describe('simFingerprint (#642 A.1)', () => {
  it('is 8 hex, stable, and moves with any tunable in force', () => {
    const base = simFingerprint();
    expect(base).toMatch(/^[0-9a-f]{8}$/);
    expect(simFingerprint()).toBe(base);
    const restore = applyTunables({ 'MOVEMENT.SLIDE_SPEED_BOOST': 1.2 });
    try {
      expect(simFingerprint()).not.toBe(base);
    } finally {
      restore();
    }
    expect(simFingerprint()).toBe(base);
  });

  it('the page claims the tables this checkout holds (SIM_FINGERPRINT is current)', () => {
    // A gameplay table changed: `pnpm campaign --sim-fingerprint --write` (or `--baselines --write`).
    expect(SIM_FINGERPRINT, 'simFingerprint.generated.ts is stale: pnpm campaign --sim-fingerprint --write').toBe(simFingerprint());
  });
});
