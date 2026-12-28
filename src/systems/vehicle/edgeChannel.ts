/**
 * edgeChannel.ts — the vehicle's edge angle this step (rad, right positive; ±π upside down), for
 * the ghost's edge channel (codec v7, #659 C.2). A vehicle with no edge leaves it at 0.
 */
import { defineRunState, type Run } from '../../sim/core/runScope';

const slot = defineRunState('vehicle-edge', () => ({ angle: 0 }));

export function setVehicleEdge(angle: number, run?: Run): void {
  slot(run).angle = Number.isFinite(angle) ? angle : 0;
}

export function getVehicleEdge(run?: Run): number {
  return slot(run).angle;
}
