/**
 * PillarFragmentRegistry — global cap on live pillar debris rigid bodies.
 *
 * Mirrors the FloatingObjectRegistry pattern: a module-level counter so
 * fragment spawns across segments share one budget (max 30 live fragments).
 */

import { defineRunState } from '../../sim/core/runScope';

export const MAX_LIVE_PILLAR_FRAGMENTS = 30;

const fragmentState = defineRunState('pillar-fragments', () => ({
  liveFragmentCount: 0,
}));

/**
 * Try to reserve fragment slots. Returns the number actually granted
 * (may be less than requested when the global cap is reached).
 */
export function tryAcquirePillarFragmentSlots(requested: number): number {
  const pf = fragmentState();
  const available = MAX_LIVE_PILLAR_FRAGMENTS - pf.liveFragmentCount;
  const granted = Math.max(0, Math.min(requested, available));
  pf.liveFragmentCount += granted;
  return granted;
}

/** Release fragment slots when debris despawns or the pool is cleared. */
export function releasePillarFragmentSlots(count: number): void {
  const pf = fragmentState();
  pf.liveFragmentCount = Math.max(0, pf.liveFragmentCount - count);
}

/** Reset on run restart / level unload. */
export function clearPillarFragmentRegistry(): void {
  const pf = fragmentState();
  pf.liveFragmentCount = 0;
}
