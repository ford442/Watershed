/**
 * forkReadout.ts — where the player is against the fork ahead, from the scene to the HUD: the
 * expedition's stage (src/experience/expedition/) writes it a few times a second, and only what the
 * HUD shows changes it. Also the best depth as it stood at the launch, which the run itself moves.
 */
import type { Channel } from '../../systems/expedition/channelPlan';
import type { DepthRecord } from '../../systems/expedition/expeditionLedger';

export interface ForkReadout {
  /** River left to the gates, m, to the nearest ten; null while there is none to measure. */
  metres: number | null;
  /** The side of the centreline the vehicle is on: the channel it takes if it crosses there. */
  side: Channel;
  /** The deepest run before this one. */
  best: DepthRecord | null;
}

const NONE: ForkReadout = { metres: null, side: 0, best: null };
// The page's one HUD; the stage puts it back to NONE as it unmounts.
let readout: ForkReadout = NONE;
const listeners = new Set<() => void>();

export const getForkReadout = (): ForkReadout => readout;

export function setForkReadout(next: Partial<ForkReadout> | null): void {
  const merged = next === null ? NONE : { ...readout, ...next };
  if (merged.metres === readout.metres && merged.side === readout.side && merged.best === readout.best) return;
  readout = merged;
  for (const listener of listeners) listener();
}

export function subscribeForkReadout(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
