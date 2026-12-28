/**
 * temporalGate — whether this page may accumulate frames (#669 A). The quality
 * preset asks (`EffectPresence.temporalAA`); this answers.
 *
 * Off under a capture run: its baselines are single frames, and an accumulated
 * one depends on how many came before. Off under reduced motion: whatever smear
 * is left in fast water is the last thing that player wants. `?taa=1|0` overrides
 * both ways (the perf-trace gate measures it under `?screenshot=1`).
 */
import { queryParam } from '../../../config/queryFlags';
import { isVisualCaptureMode } from '../../../rendering/rendererConfig';
import { getComfort } from '../../../systems/settings/comfortRuntime';

export function temporalAaAllowed(search?: string): boolean {
  const flag = queryParam('taa', search);
  if (flag === '1') return true;
  if (flag === '0') return false;
  return !isVisualCaptureMode(search) && !getComfort().reducedMotion;
}
