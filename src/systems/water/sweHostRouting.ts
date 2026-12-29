/**
 * sweHostRouting — the router half of the SWE host (sweHost.ts split): the
 * launch-hour discharge routed down the campaign chain, on this thread
 * (`currentRouter`) or in the sim worker (`syncWorkerRouter`), and the
 * per-step weather / release / chain-index inputs both take.
 */

import type { WatershedNativeModule } from './wasmAbi';
import type { SimWorkerProxy } from '../../sim/createSimWorkerProxy';
import type { WorkerSweSim } from '../../sim/workerSweSim';
import { SWE_MEAN_DEPTH } from './SWEHeightField';
import {
  createRiverRouter,
  routedEdgeInflow,
  type RiverRouter,
  type RoutedEdges,
  type RouterRelease,
  type RouterWeather,
  type RoutingForecast,
} from './riverRouter';
import { getHazardRelease } from '../hazards/hazardLive';
import { getRoutingReach, routingChainIndex, type RoutingReach } from '../map/routingReach';
import { DEFAULT_FORECAST_INPUTS } from '../../constants/forecast';
import { useGameStore } from '../GameState';
import { GRAVITY } from '../../constants/game';
import { ACTIVE_MAP_ID } from '../../maps/registry';
import { getActiveConditions, getActiveLaunchHour, getActiveWeather, getRunSession } from '../journey/runSession';
import { getDirectorOverSegment } from '../weather/weatherDirector';
import { launchWeatherOf } from '../weather/weatherScript';

export interface RouterState {
  router: RiverRouter | null;
  /** The run (`runId`) the router was spun up for; a new run (or hour) re-routes from launch. */
  session: number | null;
  launchHour: number;
}

/**
 * The chain the run's water is routed on: the campaign's, or — for a map off it (the taught
 * reach) — that map's own, so it has a current too.
 */
export function runRoutingReach(): RoutingReach {
  const campaign = getRoutingReach();
  const mapId = getRunSession()?.mapId ?? ACTIVE_MAP_ID;
  return campaign.mapIds.includes(mapId) ? campaign : getRoutingReach(mapId);
}

/**
 * The router for the current run, rebuilt when the run or its launch hour
 * changes. Null without the ABI-10 exports — the window then steps with every
 * edge transmissive, exactly as before routing.
 */
export function currentRouter(wasm: WatershedNativeModule | null, state: RouterState): RiverRouter | null {
  if (!wasm) return null;
  const session = getRunSession()?.runId ?? null;
  const launchHour = getActiveLaunchHour();
  if (state.router && state.session === session && state.launchHour === launchHour) return state.router;
  state.router?.dispose();
  state.router = createRiverRouter(wasm, runRoutingReach(), launchHour, { forecast: runRoutingForecast() });
  state.session = session;
  state.launchHour = launchHour;
  return state.router;
}

/**
 * The forecast the run's router spins up on: the day's melt inputs and the
 * weather at launch (script step 0). Later steps arrive per step (setWeather).
 */
export function runRoutingForecast(): RoutingForecast {
  const { temperature, snowpackIndex, weatherScript } = getActiveConditions();
  return { ...DEFAULT_FORECAST_INPUTS, temperature, snowpackIndex, weather: launchWeatherOf(weatherScript) };
}

/**
 * The river weather this step routes: the WeatherDirector's, as a fresh value
 * for the worker message, with the segment it sits over resolved to its reach.
 */
export function routerWeatherNow(): RouterWeather {
  const weather = getActiveWeather();
  const over = getDirectorOverSegment();
  const overChainIndex =
    over === null ? null : routingChainIndex(runRoutingReach(), getRunSession()?.mapId ?? ACTIVE_MAP_ID, over);
  return { type: weather.type, intensity: weather.intensity, overChainIndex };
}

/**
 * A hazard's release this step (#578 A) — an open dam's gates — on the routed
 * chain: the discharge joins at the top of the hazard's segment. A fresh value
 * for the worker message; null when nothing is releasing or the segment is off
 * the chain (a player river past the campaign's end).
 */
export function routerReleaseNow(): RouterRelease | null {
  const release = getHazardRelease();
  if (!release) return null;
  const chainIndex = routingChainIndex(
    runRoutingReach(),
    getRunSession()?.mapId ?? ACTIVE_MAP_ID,
    release.segmentIndex,
  );
  return chainIndex === null ? null : { discharge: release.discharge, chainIndex };
}

/** The player's position on the routed chain, or null off it. */
export function playerChainIndex(reach: RoutingReach): number | null {
  const mapId = getRunSession()?.mapId ?? ACTIVE_MAP_ID;
  return routingChainIndex(reach, mapId, useGameStore.getState().currentSegmentIndex);
}

/** Routed state for the player's segment, as the (η, u, w) an entering cell takes. */
export function routedInflow(router: RiverRouter | null): RoutedEdges | null {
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
export function syncWorkerRouter(grid: WorkerSweSim, state: WorkerRouterState): number | null {
  const session = getRunSession()?.runId ?? null;
  const launchHour = getActiveLaunchHour();
  if (state.proxy !== grid.proxy || state.session !== session || state.launchHour !== launchHour || !state.reach) {
    const reach = runRoutingReach();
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
