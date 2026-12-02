/**
 * sweHost — the field half of WaterForceSystem (#467 split).
 *
 * Owns what happens to the player-centred SWE window each frame, on whichever
 * backend steps it (sim worker, main-thread WASM, or the WGSL twin):
 *
 * - The window follows the vehicle on the world's cell lattice; every
 *   whole-cell move scrolls h/u/w/b with the world first (sweScroll.ts / swe.h),
 *   so a splash stays where it landed instead of riding the camera.
 * - The canyon floor is re-rasterized into `b` when the window or the treadmill
 *   moves (refreshBed), then committed to the stepper.
 * - The upstream (+Z) edge takes the launch-hour discharge routed down the
 *   campaign chain (riverRouter.ts → emscripten/routing.cpp); entering cells and
 *   a freshly placed window take the same routed state. On `wasm-worker` the
 *   router lives in the sim worker and only the chain index travels per step.
 * - Steps at the budget's rate with disturbances and authored hydro events, and
 *   uploads the height + surface textures FlowingWater displaces by.
 *
 * Forces are the other half: waterForceBridge.ts.
 */

import * as THREE from 'three';
import type { WatershedNativeModule } from './wasmAbi';
import type { SweEventCall, SweSim, SweStepInput } from './sweSim';
import type { SimWorkerProxy } from '../../sim/createSimWorkerProxy';
import { packHalfFloats } from './halfFloatPack';
import { isWorkerSweSim, type WorkerSweSim } from '../../sim/workerSweSim';
import {
  SWE_MEAN_DEPTH,
  consumeSWEDisturbances,
  updateSWEHeightFieldSnapshot,
} from './SWEHeightField';
import { sweStepInterval, type SWEBudget } from './sweQuality';
import { SWE_REST_INFLOW, advanceSweWindow, type SweInflow, type SweWindow } from './sweScroll';
import {
  createRiverRouter,
  routedEdgeInflow,
  type RiverRouter,
  type RouterRelease,
  type RouterWeather,
  type RoutingForecast,
} from './riverRouter';
import { getHazardRelease } from '../hazards/hazardLive';
import { getRoutingReach, routingChainIndex, type RoutingReach } from '../map/routingReach';
import { DEFAULT_FORECAST_INPUTS } from '../../constants/forecast';
import {
  getBathymetryRevision,
  getRegisteredBathymetryCount,
  getRegisteredBathymetrySource,
  sampleBathymetryInto,
} from './bathymetrySampler';
import { publishSWEBedSnapshot } from './sweBedDebug';
import { setSweChecksumGrid } from './sweChecksum';
import { setSweStageWindow } from './sweStageProbe';
import { useGameStore } from '../GameState';
import { runHeightfieldChores } from '../../rendering/gpuChores';
import type { SWEFlowGrid } from './sampleSWEFlow';
import { GRAVITY } from '../../constants/game';
import { applyHydroEventsToGrid, parseHydroEvents } from './hydroEvents';
import { ACTIVE_MAP_ID } from '../../maps/registry';
import {
  getActiveConditions,
  getActiveLaunchHour,
  getActiveWeather,
  getRunMap,
  getRunSession,
} from '../journey/runSession';
import { getDirectorOverSegment } from '../weather/weatherDirector';
import { createWeatherSurgeState, resetWeatherSurge, stepWeatherSurge, type WeatherSurgeState } from './weatherSurge';
import { accumulateFieldErosion } from './erosionField';
import type { ErosionFieldView } from '../../terrain/erosion';
import { launchWeatherOf } from '../weather/weatherScript';
import { traceEnd, traceName, traceStart } from '../../debug/trace/traceProbe';

const SWE_STEP_SPAN = traceName('swe-step');

function worldToGridIndex(
  worldX: number,
  worldZ: number,
  originX: number,
  originZ: number,
  budget: SWEBudget,
): { gx: number; gz: number } | null {
  const gx = Math.round((worldX - originX) / budget.cellSize);
  const gz = Math.round((worldZ - originZ) / budget.cellSize);
  if (gx < 0 || gx >= budget.width || gz < 0 || gz >= budget.height) return null;
  return { gx, gz };
}

export function toFlowGrid(
  grid: SweSim,
  originX: number,
  originZ: number,
): SWEFlowGrid {
  return {
    h: grid.h,
    u: grid.u,
    w: grid.w,
    b: grid.b,
    width: grid.width,
    height: grid.height,
    cellSize: grid.dx,
    originX,
    originZ,
  };
}

function applyDisturbances(
  grid: SweSim,
  originX: number,
  originZ: number,
  disturbances: ReturnType<typeof consumeSWEDisturbances>,
  budget: SWEBudget,
): void {
  for (const d of disturbances) {
    const center = worldToGridIndex(d.worldX, d.worldZ, originX, originZ, budget);
    if (!center) continue;

    const radiusCells = Math.max(1, Math.ceil(d.radius / budget.cellSize));
    for (let dz = -radiusCells; dz <= radiusCells; dz += 1) {
      for (let dx = -radiusCells; dx <= radiusCells; dx += 1) {
        const gx = center.gx + dx;
        const gz = center.gz + dz;
        if (gx < 0 || gx >= grid.width || gz < 0 || gz >= grid.height) continue;
        const dist = Math.hypot(dx, dz) * budget.cellSize;
        if (dist > d.radius) continue;
        const falloff = Math.exp(-(dist * dist) / Math.max(d.radius * d.radius, 0.01));
        const idx = gz * grid.width + gx;
        grid.addSurface(idx, d.amplitude * falloff);
      }
    }
  }
}

/**
 * Pack the field into the two half-float DataTextures and flag them for upload
 * (#533, #554 B.1). The sources are the sim's `h` (the heap view on wasm-main,
 * the mirror on wasm-worker / wgsl) and the RGBA plane `packSurface` returns —
 * packed by one native call here on wasm-main, by the worker (or the GPU)
 * before the frame crossed. Each texture owns one Uint16Array, allocated with
 * it; this is one table-driven pass per value (packHalfFloats, ~0.1 ms for a
 * 128 × 80 window) and allocates nothing. Half floats are what makes the
 * textures linearly filterable on every WebGL2 GPU (RGBA32F needs
 * OES_texture_float_linear, which most mobile GPUs lack), so the surface
 * samples η and flow smoothly instead of in cell-sized steps.
 */
function uploadHeightTexture(
  grid: SweSim,
  texture: THREE.DataTexture,
  flowTexture: THREE.DataTexture,
  originX: number,
  originZ: number,
  budget: SWEBudget,
): void {
  packHalfFloats(grid.h, texture.image.data as Uint16Array);
  texture.needsUpdate = true;
  // Same fieldVersion, same origin: (u, w, depth, div) for the field `h` holds.
  packHalfFloats(grid.packSurface(SWE_MEAN_DEPTH), flowTexture.image.data as Uint16Array);
  flowTexture.needsUpdate = true;
  updateSWEHeightFieldSnapshot({
    texture,
    flowTexture,
    originX,
    originZ,
    cellSize: budget.cellSize,
    width: budget.width,
    height: budget.height,
    displacementScale: budget.displacementScale,
    enabled: true,
  });
}

export interface BedState {
  valid: boolean;
  revision: number;
  originX: number;
  originZ: number;
}

/**
 * Re-rasterize the canyon floor into `grid.b` when the sampling window has
 * moved a whole cell or the treadmill has swapped segments. Every cell is
 * rewritten, so a recycled slot cannot leak its predecessor's bed. The frame
 * scrolls the field first, so this overwrites a bed that is already in the new
 * index frame, with the world-correct floor.
 */
function refreshBed(
  grid: SweSim,
  originX: number,
  originZ: number,
  budget: SWEBudget,
  state: BedState,
): void {
  const revision = getBathymetryRevision();
  // The window only ever moves by whole cells (advanceSweWindow), so half a cell
  // is a threshold no rounding can miss — a scroll always re-rasterizes.
  const moved =
    Math.abs(originX - state.originX) >= budget.cellSize * 0.5 ||
    Math.abs(originZ - state.originZ) >= budget.cellSize * 0.5;
  if (state.valid && revision === state.revision && !moved) return;

  const covered = sampleBathymetryInto(
    grid.b,
    originX,
    originZ,
    budget.cellSize,
    grid.width,
    grid.height,
  );
  const repaired = grid.commitBed();

  state.valid = true;
  state.revision = revision;
  state.originX = originX;
  state.originZ = originZ;

  publishSWEBedSnapshot({
    bed: grid.b,
    width: grid.width,
    height: grid.height,
    cellSize: budget.cellSize,
    originX,
    originZ,
    coveredCells: covered,
    repairedCells: repaired,
    sourceCount: getRegisteredBathymetryCount(),
  });
}

/** Integrate one step of the field's shear into the live segments' erosion planes. */
function erodeUnder(state: SweHostState, grid: SweSim, originX: number, originZ: number, dt: number): void {
  const view = state.erosion ?? (state.erosion = {
    h: grid.h, u: grid.u, w: grid.w, b: grid.b,
    width: grid.width, height: grid.height, cellSize: grid.dx,
    originX, originZ, stillDepth: SWE_MEAN_DEPTH,
  });
  view.h = grid.h;
  view.u = grid.u;
  view.w = grid.w;
  view.b = grid.b;
  view.width = grid.width;
  view.height = grid.height;
  view.cellSize = grid.dx;
  view.originX = originX;
  view.originZ = originZ;
  accumulateFieldErosion(view, dt);
}

/** Seconds of slack in the step-rate compare (see sweHostFrame). */
const SWE_STEP_EPSILON = 1e-6;

export interface RouterState {
  router: RiverRouter | null;
  /** The run (`runId`) the router was spun up for; a new run (or hour) re-routes from launch. */
  session: number | null;
  launchHour: number;
}

/**
 * The router for the current run, rebuilt when the run or its launch hour
 * changes. Null without the ABI-10 exports — the window then steps with every
 * edge transmissive, exactly as before routing.
 */
function currentRouter(wasm: WatershedNativeModule | null, state: RouterState): RiverRouter | null {
  if (!wasm) return null;
  const session = getRunSession()?.runId ?? null;
  const launchHour = getActiveLaunchHour();
  if (state.router && state.session === session && state.launchHour === launchHour) return state.router;
  state.router?.dispose();
  state.router = createRiverRouter(wasm, getRoutingReach(), launchHour, { forecast: runRoutingForecast() });
  state.session = session;
  state.launchHour = launchHour;
  return state.router;
}

/**
 * The forecast the run's router spins up on: the day's melt inputs and the
 * weather at launch (script step 0). Later steps arrive per step (setWeather).
 */
function runRoutingForecast(): RoutingForecast {
  const { temperature, snowpackIndex, weatherScript } = getActiveConditions();
  return { ...DEFAULT_FORECAST_INPUTS, temperature, snowpackIndex, weather: launchWeatherOf(weatherScript) };
}

/**
 * The river weather this step routes: the WeatherDirector's, as a fresh value
 * for the worker message, with the segment it sits over resolved to its reach.
 */
function routerWeatherNow(): RouterWeather {
  const weather = getActiveWeather();
  const over = getDirectorOverSegment();
  const overChainIndex =
    over === null ? null : routingChainIndex(getRoutingReach(), getRunSession()?.mapId ?? ACTIVE_MAP_ID, over);
  return { type: weather.type, intensity: weather.intensity, overChainIndex };
}

/**
 * A hazard's release this step (#578 A) — an open dam's gates — on the routed
 * chain: the discharge joins at the top of the hazard's segment. A fresh value
 * for the worker message; null when nothing is releasing or the segment is off
 * the chain (a player river past the campaign's end).
 */
function routerReleaseNow(): RouterRelease | null {
  const release = getHazardRelease();
  if (!release) return null;
  const chainIndex = routingChainIndex(
    getRoutingReach(),
    getRunSession()?.mapId ?? ACTIVE_MAP_ID,
    release.segmentIndex,
  );
  return chainIndex === null ? null : { discharge: release.discharge, chainIndex };
}

/** The player's position on the routed chain, or null off it. */
function playerChainIndex(reach: RoutingReach): number | null {
  const mapId = getRunSession()?.mapId ?? ACTIVE_MAP_ID;
  return routingChainIndex(reach, mapId, useGameStore.getState().currentSegmentIndex);
}

/** Routed state for the player's segment, as the (η, u, w) an entering cell takes. */
function routedInflow(router: RiverRouter | null): { edgeEta: number; inflow: SweInflow } | null {
  if (!router) return null;
  return routedEdgeInflow(router, playerChainIndex(router.reach), SWE_MEAN_DEPTH, GRAVITY);
}

export interface WorkerRouterState {
  /** Proxy the router was sent to; a different one (never, today) re-sends. */
  proxy: SimWorkerProxy | null;
  session: number | null;
  launchHour: number;
  reach: RoutingReach | null;
}

/**
 * `currentRouter` for the `wasm-worker` backend: the router lives in the sim
 * worker. (Re)send it when the run or its launch hour changes — the same
 * trigger, at the same point in the frame, as the main-thread rebuild — and
 * return the chain index the frame's SCROLL / STEP carry. No native call here.
 */
function syncWorkerRouter(grid: WorkerSweSim, state: WorkerRouterState): number | null {
  const session = getRunSession()?.runId ?? null;
  const launchHour = getActiveLaunchHour();
  if (state.proxy !== grid.proxy || state.session !== session || state.launchHour !== launchHour || !state.reach) {
    const reach = getRoutingReach();
    grid.proxy.post({
      type: 'ROUTER',
      reach,
      launchHour,
      forecast: runRoutingForecast(),
      H: SWE_MEAN_DEPTH,
      g: GRAVITY,
    });
    state.proxy = grid.proxy;
    state.session = session;
    state.launchHour = launchHour;
    state.reach = reach;
  }
  return playerChainIndex(state.reach);
}

/** Everything the field keeps between frames; the component holds one per mount. */
export interface SweHostState {
  grid: SweSim | null;
  texture: THREE.DataTexture | null;
  flowTexture: THREE.DataTexture | null;
  /** Where the live grid's window sits on the world's cell lattice; null until the first frame after a (re)build. */
  window: SweWindow | null;
  stepAccumulator: number;
  /**
   * Seconds the clocks have already advanced but the field has not yet
   * integrated (#533): the sub-step cap's shortfall, put back in
   * `stepAccumulator` so the field integrates it on the next step, and kept
   * here so the clocks do not advance over it a second time (`takeSweStep`).
   * 0 after every step, and in practice always: four sub-steps cover the
   * 0.05 s cap down to a 0.0125 s CFL limit.
   */
  fieldDebt: number;
  /**
   * Seconds of solver steps this run: the clock authored surge fronts and the
   * squall front move on, so a replay stepped alike puts them in the same
   * cells on the same step. Advances by each step's new time only — a
   * re-queued shortfall (`fieldDebt`) is not counted twice — so it agrees
   * with the time the field integrated to within the outstanding debt.
   */
  simTime: number;
  /** The run (`runId`) `simTime` and `surge` count for; a new run restarts both. */
  simRun: number | null;
  /** The director's squall front, if one is crossing the window. */
  surge: WeatherSurgeState;
  /** The field as the erosion integrator reads it (#487 E); reused every step. */
  erosion: ErosionFieldView | null;
  uploadedVersion: number;
  /** Bed refresh bookkeeping: re-rasterize only when the window slides a cell or the treadmill changes. */
  bed: BedState;
  router: RouterState;
  workerRouter: WorkerRouterState;
}

export function createSweHostState(): SweHostState {
  return {
    grid: null,
    texture: null,
    flowTexture: null,
    window: null,
    stepAccumulator: 0,
    fieldDebt: 0,
    simTime: 0,
    simRun: null,
    surge: createWeatherSurgeState(),
    erosion: null,
    uploadedVersion: -1,
    bed: { valid: false, revision: -1, originX: 0, originZ: 0 },
    router: { router: null, session: null, launchHour: Number.NaN },
    workerRouter: { proxy: null, session: null, launchHour: Number.NaN, reach: null },
  };
}

/** A freshly installed grid starts on a new window, an empty bed and no upload. */
export function resetSweHostForGrid(state: SweHostState): void {
  state.stepAccumulator = 0;
  state.fieldDebt = 0;
  resetWeatherSurge(state.surge);
  state.uploadedVersion = -1;
  state.bed = { valid: false, revision: -1, originX: 0, originZ: 0 };
  state.window = null;
}

/** Longest step the frame loop asks the solver for (s); a hitch beyond it is dropped, not integrated. */
export const SWE_MAX_STEP_DT = 0.05;

/** The two numbers of `SweHostState` the step clock owns. */
export interface SweStepClock {
  stepAccumulator: number;
  fieldDebt: number;
}

/**
 * One frame of the step clock (#533). `owed` is the solver's reported
 * shortfall (`SweSim.takeShortfall`): it goes back in the accumulator, so the
 * field integrates it on this or a later step, and into `fieldDebt`, because
 * the clocks already advanced over it. Returns null when no step is due, else
 * `stepDt` (what the solver is asked to integrate) and `clockDt` (what simTime,
 * the router, the hydro events and the surge front advance by: stepDt less the
 * debt it repays). Debt is repaid first, so a hitch past SWE_MAX_STEP_DT drops
 * new time, never owed time — `owed` never exceeds a step, which never exceeds
 * the cap — and the debt is 0 again after every step. Summed over a run, the
 * clocks therefore equal the time the field integrated plus whatever shortfall
 * has not been reported yet (a step, on the async backends).
 */
export function takeSweStep(
  clock: SweStepClock,
  frameDt: number,
  interval: number,
  owed: number,
): { stepDt: number; clockDt: number } | null {
  if (owed > 0 && Number.isFinite(owed)) {
    clock.stepAccumulator += owed;
    clock.fieldDebt += owed;
  }
  clock.stepAccumulator += frameDt;
  if (clock.stepAccumulator < interval - SWE_STEP_EPSILON) return null;
  const stepDt = Math.min(clock.stepAccumulator, SWE_MAX_STEP_DT);
  const repaid = Math.min(clock.fieldDebt, stepDt);
  clock.stepAccumulator = 0;
  // Nothing is left in the accumulator, so nothing is owed any more.
  clock.fieldDebt = 0;
  return { stepDt, clockDt: stepDt - repaid };
}

// run-state: cache — keyed by the raw list's identity; a pure parse of it
let hydroEventsCache: { raw: unknown; parsed: ReturnType<typeof parseHydroEvents> } | null = null;

/**
 * The run map's hydro events, parsed once per map (#533): this ran
 * `parseHydroEvents` — allocating and FNV-hashing every id — on every SWE
 * step. Keyed by the raw list's identity, so a map swap (a new levelData)
 * re-parses and an unchanged map never does.
 */
function runHydroEvents(raw: Parameters<typeof parseHydroEvents>[0]): ReturnType<typeof parseHydroEvents> {
  if (hydroEventsCache === null || hydroEventsCache.raw !== raw) {
    hydroEventsCache = { raw, parsed: parseHydroEvents(raw) };
  }
  return hydroEventsCache.parsed;
}

/** Drop the router(s) when the system unmounts. */
export function disposeSweHostRouters(state: SweHostState): void {
  state.router.router?.dispose();
  state.router = { router: null, session: null, launchHour: Number.NaN };
  state.workerRouter.proxy?.post({ type: 'DISPOSE_ROUTER' });
  state.workerRouter = { proxy: null, session: null, launchHour: Number.NaN, reach: null };
  setSweChecksumGrid(null);
  setSweStageWindow(null);
}

/**
 * One frame of the field: place the window on the vehicle, scroll, refresh the
 * bed, step at the budget's rate, upload. Returns the window origin every
 * consumer reads this frame (never the raw anchor) and whether SWE is live.
 * `wasm` is the main-thread module (null on sim-worker / WGSL boots).
 */
export function sweHostFrame(
  state: SweHostState,
  budget: SWEBudget,
  wasm: WatershedNativeModule | null,
  anchor: { x: number; z: number },
  dt: number,
): { originX: number; originZ: number; sweEnabled: boolean } {
  // The window centres on the vehicle but sits on the world's cell lattice,
  // moving only by whole cells: a cell keeps its world position while it
  // survives. Every consumer below reads this origin, never the raw anchor.
  const advance = advanceSweWindow(state.window, anchor.x, anchor.z, budget);
  const sweWindow = advance?.window ?? state.window;
  const originX = sweWindow?.originX ?? anchor.x - (budget.width * budget.cellSize) * 0.5;
  const originZ = sweWindow?.originZ ?? anchor.z - (budget.height * budget.cellSize) * 0.5;

  const { grid, texture, flowTexture } = state;
  if (budget.enabled && grid && texture && flowTexture) {
    // Carry the previous step's field into the new window's index frame BEFORE
    // the bed is rewritten and the solver runs. The solver is origin-blind and
    // the rasterizer only rewrites `b`, so without this h/u/w would stay in
    // their old slots while the canyon moved underneath them. A jump larger
    // than the grid (respawn) saturates: the field restarts at the routed
    // state. Entering cells take the routed river, not still water.
    //
    // On wasm-worker the router is the worker's: the chain index rides on the
    // SCROLL / STEP and the worker derives the same edge the branch below does.
    const remote = isWorkerSweSim(grid) ? grid : null;
    const chainIndex = remote ? syncWorkerRouter(remote, state.workerRouter) : null;
    const router = remote ? null : currentRouter(wasm, state.router);
    const routed = remote ? null : routedInflow(router);
    const fill = routed?.inflow ?? SWE_REST_INFLOW;
    if (advance) {
      if (remote) {
        const route = { chainIndex };
        if (state.window === null) {
          remote.scrollRouted(grid.width, 0, route, true, originX, originZ);
        } else if (advance.shiftX !== 0 || advance.shiftZ !== 0) {
          remote.scrollRouted(advance.shiftX, advance.shiftZ, route, false, originX, originZ);
        }
      } else if (state.window === null && routed) {
        // A fresh window starts as the river it sits in, so the routed stage
        // does not have to bore in from the edge on every rebuild.
        grid.scroll(grid.width, 0, fill);
      } else if (advance.shiftX !== 0 || advance.shiftZ !== 0) {
        grid.scroll(advance.shiftX, advance.shiftZ, fill);
      }
      state.window = advance.window;
    }
    remote?.setOrigin(originX, originZ);

    refreshBed(grid, originX, originZ, budget, state.bed);

    // Step-rate budget: accumulate render deltas and take one SWE step per
    // budgeted interval, so a 30Hz preset costs half a 60Hz preset's steps.
    // The epsilon keeps a fixed 1/60 s clock (scripted / replay frames) on
    // exactly one step per 60 Hz interval: float sums of 1/60 can land a hair
    // short of it and skip a step, which a replay would then carry forever.
    const interval = sweStepInterval(budget);
    // Time the solver was asked for and did not integrate (the sub-step cap,
    // #533) goes back in the accumulator; on wasm-main it is known the moment
    // the step returns, on wasm-worker / wgsl when the frame lands. The clocks
    // already advanced over it, so it is also debt they must not count again.
    const due = takeSweStep(state, dt, interval, grid.takeShortfall());
    if (due) {
      const { stepDt, clockDt } = due;
      // The director's weather and any hazard's release for this step, then the
      // advance (the worker does the same).
      const weather = routerWeatherNow();
      const release = routerReleaseNow();
      router?.setWeather(weather);
      router?.setRelease(release);
      router?.advance(clockDt);
      const run = getRunSession()?.runId ?? null;
      if (state.simRun !== run) {
        state.simRun = run;
        state.simTime = 0;
        state.fieldDebt = 0;
        resetWeatherSurge(state.surge);
      }
      state.simTime += clockDt;

      applyDisturbances(grid, originX, originZ, consumeSWEDisturbances(), budget);

      // Authored hydro events run after the step, through the same backend.
      const hydroEvents = runHydroEvents(getRunMap().levelData.hydroEvents);
      const eventCalls: SweEventCall[] = [];
      applyHydroEventsToGrid(
        {
          h: grid.h,
          u: grid.u,
          w: grid.w,
          b: grid.b,
          width: grid.width,
          height: grid.height,
          cellSize: grid.dx,
          originX,
          originZ,
          stillDepth: SWE_MEAN_DEPTH,
        },
        hydroEvents,
        getActiveLaunchHour(),
        (event) => {
          const source = getRegisteredBathymetrySource(event.segmentIndex);
          if (!source) return null;
          return { x: source.centerX, z: source.centerZ };
        },
        clockDt,
        (kind, cx, cz, radius, strength, dtEvent) => {
          eventCalls.push({ kind, cx, cz, radius, strength, dt: dtEvent });
        },
        state.simTime,
      );
      // A squall the director strengthens over (or above) the player's reach sends one front.
      const squall = stepWeatherSurge(
        state.surge,
        weather,
        playerChainIndex(getRoutingReach()),
        { originX, originZ, width: grid.width, height: grid.height, dx: grid.dx, depth: SWE_MEAN_DEPTH },
        clockDt,
      );
      if (squall) eventCalls.push(squall);

      // Bed sampled from the canyon floor by refreshBed() above (#374
      // Phase 2). Uncovered cells read as dry land, not open water.
      const stepInput: SweStepInput = {
        dt: stepDt,
        g: GRAVITY,
        H: SWE_MEAN_DEPTH,
        originX,
        originZ,
        events: eventCalls,
        // Upstream edge = the routed discharge at the player's segment; the
        // hull reads it back through sampleSWEFlow like any other η.
        edgeEta: routed?.edgeEta,
      };
      // The worker's router advances by the same new time the clocks did.
      if (remote) {
        remote.stepRouted(stepInput, {
          chainIndex,
          weather,
          ...(release ? { release } : {}),
          ...(clockDt === stepDt ? {} : { advance: clockDt }),
        });
      } else {
        // On this thread (wasm-main / wgsl): its own span; a worker's is the sim worker's STEP (#559 D).
        const traced = traceStart();
        grid.step(stepInput);
        traceEnd(SWE_STEP_SPAN, traced);
      }
      // The river works its bed (#487 E). On this thread the field just
      // stepped; a worker's lands a message later, below.
      if (!remote) erodeUnder(state, grid, originX, originZ, stepDt);
    }
    if (remote && grid.fieldVersion !== state.uploadedVersion) erodeUnder(state, grid, originX, originZ, sweStepInterval(budget));
    // WASM bumps fieldVersion inside step(); WGSL when its readback lands.
    if (grid.fieldVersion !== state.uploadedVersion) {
      state.uploadedVersion = grid.fieldVersion;
      uploadHeightTexture(grid, texture, flowTexture, originX, originZ, budget);
      runHeightfieldChores(grid.h, grid.width, grid.height);
    } else {
      // Grid didn't step, but the player moved — keep the sampling window
      // anchored so the displacement doesn't lag behind the camera.
      updateSWEHeightFieldSnapshot({ originX, originZ });
    }
  }

  setSweChecksumGrid(budget.enabled ? grid : null);
  setSweStageWindow(budget.enabled ? grid : null, originX, originZ);
  return { originX, originZ, sweEnabled: Boolean(budget.enabled && grid) };
}
