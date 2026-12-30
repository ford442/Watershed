/**
 * waterSimSystem.ts — the water the vehicle floats in, as a SimCore system (#682 B1).
 *
 * The field and the forces were a `useFrame` in WaterForceSystem.tsx and a hand-written copy of
 * it for headless runs. Both register this now, so a page, a replay and a headless run put the
 * same water under the hull on the same step:
 *
 *   - sweHost.ts, the field half: the player-centred SWE window, its bed, the routed upstream
 *     edge, one solver step at the quality budget's rate. No texture: the page uploads what the
 *     steps left, once a frame (`presentSweHost`);
 *   - waterForceBridge.ts, the force half: buoyancy and drag on the vehicle and the debris, on
 *     one of two paths (physics/waterForceAuthority.ts).
 *
 * Order 100: after the vehicle's step (95), its tuner and the whirlpools. The impulses are in the
 * velocity the next step's world integrates. A paused run is not special: the world step still
 * runs (92), and a hull whose water stopped would sink through a pause.
 *
 * Its clock is its own, not `ctx.time`: that one starts over with the splits at every respawn, and
 * the river does not. See `CLOCK_LEAD_SEC` for the microsecond.
 */
import type { SimSystem } from '../../sim/core/SimCore';
import type { SimWorkerProxy } from '../../sim/createSimWorkerProxy';
import type { SimForceRequests } from '../../sim/simForceRequests';
import { WATER_LEVEL } from '../../constants/game';
import type { WaterForceOwner } from '../../physics/waterForceAuthority';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import { getActiveGameplayProfile } from '../gameplay/activeGameplayProfile';
import { getActiveWeather } from '../journey/runSession';
import { weatherHullScale } from '../map/weatherInflow';
import type { SWEFlowSample } from './sampleSWEFlow';
import { stepSweHost, type SweHostState } from './sweHost';
import type { SWEBudget } from './sweQuality';
import type { WatershedNativeModule } from './wasmAbi';
import { applyWaterForces, type ForceTarget } from './waterForceBridge';
import { collectWaterForceBodies, registerVehicleWaterBody, type WaterForceBody } from './WaterForceRegistry';

export const WATER_SIM_ORDER = 100;
export const WATER_SIM_ID = 'water';

const TURBULENCE_STRENGTH = 0.1;
const TURBULENCE_FREQUENCY = 2.4;

/**
 * The water's clock is this far ahead of sim time, and a step is the difference of two readings:
 * R3F's timestamps, which the water stepped on while it was a frame hook. A plain `SIM_DT` is as
 * good a number, but not the same one in its last bits, and every recorded run (`.wsrun`, ghost
 * splits, browser pins) was made on these.
 */
const CLOCK_LEAD_SEC = 1e-6;
const MAX_STEP_SEC = 0.05;

/** The sim worker's force channel, once it is up. */
export interface WaterForceWorker {
  proxy: SimWorkerProxy;
  requests: SimForceRequests<ForceTarget>;
}

export interface WaterSimBinding {
  /** The field's state: its owner allocates the grid and disposes it. */
  readonly host: SweHostState;
  getBody(): WaterForceBody | null;
  getVehicleType(): VehicleKind;
  getBudget(): SWEBudget;
  /** The module that steps the field on this thread, or null (a worker or WGSL does, or nothing). */
  getModule(): WatershedNativeModule | null;
  /** Null: the forces are this thread's, on the same step. */
  getWorker(): WaterForceWorker | null;
}

/** What the last step gave the vehicle, for readouts. */
export interface WaterStepReadout {
  owner: WaterForceOwner;
  /** The flow at the vehicle. */
  flow: SWEFlowSample;
  /** World position of the SWE window's cell (0, 0). */
  originX: number;
  originZ: number;
  /** Bodies the forces were computed for. */
  bodies: number;
}

export interface WaterSimSystem extends SimSystem {
  /** The last step's; null before one. The object is reused. */
  readonly last: Readonly<WaterStepReadout> | null;
}

export function createWaterSimSystem(binding: WaterSimBinding): WaterSimSystem {
  const { host } = binding;
  let readout: WaterStepReadout | null = null;
  /** The body the registry holds an entry for. */
  let registered: WaterForceBody | null = null;
  /** Sim seconds since the water started, and the last step's clock reading. */
  let elapsed = 0;
  let lastClock = 0;
  /** The vehicle's flow as the sim worker last sampled it. */
  const workerFlow: { current: SWEFlowSample | null } = { current: null };

  const registerBody = (body: WaterForceBody | null): void => {
    if (body === registered) return;
    registered = body;
    registerVehicleWaterBody(
      body && {
        translation: () => body.translation(),
        linvel: () => body.linvel(),
        applyImpulse: (impulse, wake) => body.applyImpulse(impulse, wake),
      },
    );
  };

  return {
    id: WATER_SIM_ID,
    order: WATER_SIM_ORDER,
    get last() {
      return readout;
    },
    step(_ctx, simDt) {
      elapsed += simDt;
      const now = elapsed + CLOCK_LEAD_SEC;
      const dt = Math.min(now - lastClock, MAX_STEP_SEC);
      lastClock = now;

      const body = binding.getBody();
      registerBody(body);
      const bodies = collectWaterForceBodies();
      if (bodies.length === 0) return;

      // Snow thickens the water the hull is in (#464): a lower flow cap on every force path, and
      // more drag. Identity for any other weather.
      const hull = weatherHullScale(getActiveWeather());
      const anchor = bodies[0]!.translation();
      const field = stepSweHost(host, binding.getBudget(), binding.getModule(), anchor, dt);
      const worker = binding.getWorker();
      const { owner, vehicleFlow } = applyWaterForces({
        bodies,
        vehicleBody: body,
        vehicleType: binding.getVehicleType(),
        anchor,
        grid: host.grid,
        originX: field.originX,
        originZ: field.originZ,
        sweEnabled: field.sweEnabled,
        dt,
        timeSeconds: now,
        // The segment's authored cap, never a biome palette: colour grading does not push the hull (#521 B).
        flowSpeed: getActiveGameplayProfile().flowCap * hull.flowCapScale,
        waterLevel: WATER_LEVEL,
        turbulenceStrength: TURBULENCE_STRENGTH,
        turbulenceFrequency: TURBULENCE_FREQUENCY,
        dragScale: hull.dragScale,
        simProxy: worker?.proxy ?? null,
        requests: worker?.requests ?? null,
        vehicleFlowRef: workerFlow,
      });
      readout ??= { owner, flow: vehicleFlow, originX: 0, originZ: 0, bodies: 0 };
      readout.owner = owner;
      readout.flow = vehicleFlow;
      readout.originX = field.originX;
      readout.originZ = field.originZ;
      readout.bodies = bodies.length;
    },
  };
}
