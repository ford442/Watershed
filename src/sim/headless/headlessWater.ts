/**
 * headlessWater.ts — a headless run's host of SimCore's `water` and `splash` (#556 B.1, #682 B1).
 *
 * The steps are the page's own (systems/water/waterSimSystem.ts and
 * splashSimSystem.ts), on the main-thread WASM stepper, which is what a scripted,
 * replayed or clocked page runs too. What is here is WaterForceSystem.tsx's
 * lifecycle without a page: one grid, settled from the start, and no textures.
 */
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import { createWasmSweSim, type SweSim } from '../../systems/water/sweSim';
import {
  clearSWEHeightField,
  consumeSWEDisturbances,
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
import { createSplashSimSystem } from '../../systems/water/splashSimSystem';
import type { SimCore } from '../core/SimCore';
import type { QualityPreset } from '../../systems/session/sessionStore';
import type { RapierBody } from '../../physics/rapierTypes';
import type { VehicleKind } from '../../vehicles/vehicleKind';

export interface HeadlessWater {
  readonly budget: SWEBudget;
  readonly host: SweHostState;
  /** The field's grid (null at `low`, which allocates none). */
  readonly grid: SweSim | null;
  /** What the last step gave the vehicle (the page's `waterForce` tap reads the same), or null before one. */
  readonly last: Readonly<WaterStepReadout> | null;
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
  const offs = [sim.register(water), sim.register(createSplashSimSystem({ getBody: () => body }))];

  return {
    budget,
    host,
    grid,
    get last() {
      return water.last;
    },
    dispose() {
      for (const off of offs) off();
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
