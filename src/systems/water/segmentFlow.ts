/**
 * segmentFlow — the current segment's flow multiplier and slipperiness (#535 C).
 *
 * TrackManager sets it on segment enter, a run reset puts it back to the defaults, and the
 * runner's shallow-water push reads it every physics step. It used to travel as
 * `window.__watershedFlowSpeed` / `__watershedSlipperiness`: gameplay state on a global,
 * readable only through a cast. Module state now; the harness's `window.__watershed.flowSpeed`
 * reads it for the verification scripts.
 */

import { defineRunState } from '../../sim/core/runScope';

const segmentFlow = defineRunState('segment-flow', () => ({
  flowSpeed: 1,
  slipperiness: 0,
}));

export function setSegmentFlow(nextFlowSpeed: number, nextSlipperiness: number): void {
  if (Number.isFinite(nextFlowSpeed)) segmentFlow().flowSpeed = nextFlowSpeed;
  if (Number.isFinite(nextSlipperiness)) segmentFlow().slipperiness = nextSlipperiness;
}

/** The entered segment's flow multiplier (1 before the first segment enter). */
export function getSegmentFlowSpeed(): number {
  return segmentFlow().flowSpeed;
}

export function getSegmentSlipperiness(): number {
  return segmentFlow().slipperiness;
}
