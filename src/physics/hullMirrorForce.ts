/**
 * hullMirrorForce — the TS mirror's force for the Rapier worker's raft (#467).
 *
 * Main thread only. RaftVehicle computes it from the raft state it mirrors from
 * the worker (the post-step state of the previous step — the state the next
 * step starts from, since steps are serialized) and sends it with the step as
 * `waterForce.mirror`. The worker applies it whenever the hull link has no
 * fresh sim-worker force (waterForceAuthority.ts pickHullForce), so the TS math
 * runs on one thread and the Rapier worker computes no force at all.
 */

import { telemetryNowMs } from '../utils/wallClock';
import { calculateWaterForceFallback } from '../systems/water/waterForceFallback';
import { readWaterForceDiagnostics, toNativeWaterForceConfig, DISABLED_WATER_FORCE, type PhysicsWorkerWaterTickConfig } from './physicsWorkerWaterForces';
import type { WaterForceDiagnostics } from './physicsWorkerRegistry';

export interface HullMirrorState {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
}

/** Compute-time telemetry clock (never fed back into the force). */
const now = telemetryNowMs;

/**
 * calculateWaterForceFallback on the tick params, as WaterForceDiagnostics ('fallback').
 *
 * `surfaceY` is the staged surface over the hull (`getVehicleWaterLevel()`: the covering segment's
 * sheet plus the SWE stage), null over no segment (no water: no force). The tick params' own
 * `waterLevel` is the authored sheet offset the sim worker stages for itself, not a world Y: read
 * as one it sank every hull of a descending river (the delta's spawn sits 6 m under it) and the
 * full buoyancy lifted the raft into the sky (#617 A).
 */
export function computeHullMirrorForce(
  state: HullMirrorState,
  config: PhysicsWorkerWaterTickConfig,
  surfaceY: number | null,
): WaterForceDiagnostics {
  if (!config.enabled || surfaceY === null) return { ...DISABLED_WATER_FORCE };

  const startedAt = now();
  const force = calculateWaterForceFallback(
    {
      position: state.position,
      velocity: state.velocity,
      flowDirection: { x: config.flowDirX, z: config.flowDirZ },
    },
    toNativeWaterForceConfig({ ...config, waterLevel: surfaceY }),
  );
  return readWaterForceDiagnostics(
    [
      force.forceX,
      force.forceY,
      force.forceZ,
      force.buoyancy,
      force.drag,
      force.flow,
      force.turbulence,
      force.submergedRatio,
    ],
    'fallback',
    (now() - startedAt) * 1000,
  );
}
