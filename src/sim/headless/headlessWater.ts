/**
 * headlessWater.ts — a headless run's host of SimCore's `water` (#556 B.1, #682 B1).
 *
 * The step is the page's own (systems/water/waterSimSystem.ts), on the
 * main-thread WASM stepper, which is what a scripted, replayed or clocked page
 * runs too. What is here is WaterForceSystem.tsx's lifecycle without a page: one
 * grid, settled from the start, and no textures.
 *
 * `splash()` is still a copy: SplashSystem's gates and nothing of its
 * particles. Foam draws two numbers from the run's stream per eligible frame, as
 * the component does.
 */
import { WATER_LEVEL } from '../../constants/game';
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import { createWasmSweSim, type SweSim } from '../../systems/water/sweSim';
import {
  clearSWEHeightField,
  consumeSWEDisturbances,
  injectSWEDisturbance,
  setSWEActiveBudget,
} from '../../systems/water/SWEHeightField';
import { sweBudgetForQuality, type SWEBudget } from '../../systems/water/sweQuality';
import { clearSWEBedSnapshot } from '../../systems/water/sweBedDebug';
import {
  registerVehicleWaterBody,
  setSweReadiness,
  setWaterForceSystemActive,
} from '../../systems/water/WaterForceRegistry';
import {
  createSweHostState,
  disposeSweHostRouters,
  resetSweHostForGrid,
  type SweHostState,
} from '../../systems/water/sweHost';
import { createWaterSimSystem, type WaterStepReadout } from '../../systems/water/waterSimSystem';
import { resolveSplashFrameEvents } from '../../systems/water/splashSpawnMath';
import { runSimCore, type SimCore } from '../core/SimCore';
import type { QualityPreset } from '../../systems/session/sessionStore';
import type { RapierBody } from '../../physics/rapierTypes';
import type { VehicleKind } from '../../vehicles/vehicleKind';

/** WaterPhysicsEffects' props for the runner (experience/WaterStack.tsx). */
const SPLASH_WATER_WIDTH = 12;
const SPLASH_PROXIMITY = 1.0;
const SPLASH_MAX_VELOCITY = 15;
const SPLASH_FLOW_SPEED = 1;
const SPLASH_PARTICLE_DENSITY = 1;

export interface HeadlessWater {
  readonly budget: SWEBudget;
  readonly host: SweHostState;
  /** The field's grid (null at `low`, which allocates none). */
  readonly grid: SweSim | null;
  /** What the last step gave the vehicle (the page's `waterForce` tap reads the same), or null before one. */
  readonly last: Readonly<WaterStepReadout> | null;
  /** SplashSystem's frame: the SWE disturbances the body's water contact queues. */
  splash(body: RapierBody): void;
  dispose(): void;
}

export function createHeadlessWater(
  sim: SimCore,
  native: WatershedNativeModule,
  quality: QualityPreset,
  body: RapierBody,
  vehicleType: VehicleKind = 'runner',
): HeadlessWater {
  const budget = sweBudgetForQuality(quality);
  setSWEActiveBudget(budget);
  // A previous run's last frame queued disturbances nobody consumed; they are not this run's.
  consumeSWEDisturbances();
  setWaterForceSystemActive(true);
  const host = createSweHostState();
  let grid: SweSim | null = null;
  if (budget.enabled) {
    grid = createWasmSweSim(native, budget.width, budget.height, budget.cellSize);
    host.grid = grid;
    resetSweHostForGrid(host);
    setSweReadiness('ready');
  } else {
    setSweReadiness('off');
  }

  const water = createWaterSimSystem({
    host,
    getBody: () => body,
    getVehicleType: () => vehicleType,
    getBudget: () => budget,
    getModule: () => native,
    getWorker: () => null,
  });
  const off = sim.register(water);

  let wasInWater = false;

  return {
    budget,
    host,
    grid,
    get last() {
      return water.last;
    },
    splash(vehicle) {
      const pos = vehicle.translation();
      const vel = vehicle.linvel();
      const speed = Math.sqrt(vel.x ** 2 + vel.z ** 2);
      const isInWater = pos.y < WATER_LEVEL && Math.abs(pos.x) < SPLASH_WATER_WIDTH / 2;
      const isNearWater = Math.abs(pos.y - WATER_LEVEL) < SPLASH_PROXIMITY;
      // The cruise cooldown only gates particles; the disturbance gates below never read it.
      const events = resolveSplashFrameEvents(
        wasInWater,
        isInWater,
        isNearWater,
        speed,
        SPLASH_MAX_VELOCITY,
        SPLASH_FLOW_SPEED,
        SPLASH_PARTICLE_DENSITY,
        1,
      );
      wasInWater = isInWater;
      if (events.entrySplash) injectSWEDisturbance(pos.x, pos.z, 2.2, 0.55);
      else if (events.exitSplash) injectSWEDisturbance(pos.x, pos.z, 1.4, 0.28);
      if (events.foamEligible) {
        // Two draws every eligible frame, whatever happens, so the stream stays aligned.
        const foamRoll = runSimCore().ctx.rng();
        const disturbRoll = runSimCore().ctx.rng();
        if (foamRoll < 0.1 * speed && disturbRoll < 0.15) injectSWEDisturbance(pos.x, pos.z, 0.9, 0.08);
      }
    },
    dispose() {
      off();
      disposeSweHostRouters(host);
      grid?.dispose();
      registerVehicleWaterBody(null);
      setWaterForceSystemActive(false);
      setSweReadiness('pending');
      clearSWEHeightField();
      clearSWEBedSnapshot();
    },
  };
}
