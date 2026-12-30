/**
 * waterForceAuthority.ts — two water-force paths, one owner per body per tick (#467).
 *
 *   'sim-worker'  forces.cpp in the sim worker, sampling the SWE field it steps
 *                 (WaterForceSystem's batch, simForces.ts).
 *   'ts-mirror'   calculateWaterForceFallback (waterForceFallback.ts) on the
 *                 main thread: scripted, replayed and clocked runs, `?simWorker=0`,
 *                 native-WebGPU / no-WASM boots, and a sim worker that never came
 *                 up or died.
 *
 * There is no third path. The main thread no longer calls forces.cpp itself
 * (its module, when it has one, only steps the SWE field), and no vehicle on the
 * bridge applies its own force.
 *
 * The segment-spline current model (WaterFlowForces) is gone: SWE u,w is the
 * raft's one water model. Vortex *impulses* remain until a hydroEvent vortex
 * owns that segment's SWE sink.
 */

export type WaterForceOwner = 'sim-worker' | 'ts-mirror';

/** Force (N) → Rapier impulse per second, shared by every path. */
export const WATER_FORCE_IMPULSE_SCALE = 0.001;

/**
 * Who computes this frame's forces for the bodies WaterForceSystem owns
 * (the vehicle and debris): the sim worker
 * while it is up and answering, otherwise the TS mirror.
 */
export function resolveWaterForceOwner(opts: { simWorkerForces: boolean }): WaterForceOwner {
  return opts.simWorkerForces ? 'sim-worker' : 'ts-mirror';
}

/**
 * Authored `VortexConfig` impulses are the *fallback* swirl. When a live
 * hydroEvent vortex writes that segment's SWE `u,w`, the hull already feels
 * the swirl through sampleSWEFlow → calculateWaterForce, so adding the Rapier
 * centripetal impulse on top double-applies one field.
 */
export function shouldApplyAuthoredVortexImpulse(
  segmentIndex: number | undefined,
  liveHydroVortexSegments: ReadonlySet<number>,
): boolean {
  if (segmentIndex === undefined || !Number.isFinite(segmentIndex)) return true;
  return !liveHydroVortexSegments.has(segmentIndex);
}
