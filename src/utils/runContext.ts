/**
 * runContext.ts — Active map + procedural seed identity for per-run persistence.
 */

import { ACTIVE_MAP_ID, MAP_REGISTRY, type MapRegistryId } from '../maps/registry';
import { parseUrlMapId, resolveMapId } from '../maps/campaign';
import { DEFAULT_MAP_CONFIG } from '../systems/map/MapSystem';
import { buildRunKey, getLastMapId } from '../systems/persistence/PersistenceSystem';
import { getRunSession } from '../systems/journey/runSession';
import { getActiveUserRiver, userRiverRunKeyId } from '../systems/map/userRiverSession';
import { EXPEDITION_VERSION } from '../systems/expedition/expeditionVersion';
import { queryFlags } from '../config/queryFlags';
import { getRunAssistBits } from '../systems/settings/accessRuntime';
import { assistRunKeyTag } from '../systems/settings/access';
import { useGameStore } from '../systems/GameState';
import { VEHICLES } from '../vehicles/registry';
import { defineRunState } from '../sim/core/runScope';
import type { VehicleKind } from '../vehicles/vehicleKind';

/** Parse `?seed=` from the URL; returns null when absent or invalid. */
export function parseUrlSeed(): number | null {
  const raw = queryFlags().seed;
  if (!raw) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

const overrides = defineRunState('run-overrides', () => ({
  seedOverride: null as number | null,
  vehicleOverride: null as VehicleKind | null,
}));

/** Pin the vehicle for this page (a `?replay=` runs its ghost's vehicle); null releases it. */
export function setVehicleOverride(vehicle: VehicleKind | null): void {
  overrides().vehicleOverride = vehicle;
}

/** The pinned vehicle, if any (wins over `?vehicle=` and the map's preference). */
export function getVehicleOverride(): VehicleKind | null {
  return overrides().vehicleOverride;
}

/**
 * The vehicle picked in the StartMenu for one map. Unlike the replay pin it is
 * scoped to that map: a seamless continuation into another map gets that
 * map's preference, and segment `forceVehicle` (the delta's raft launch)
 * still applies. Null for the map = "River decides" (the map's preference).
 */
let vehicleChoice: { mapId: MapRegistryId; vehicle: VehicleKind } | null = null;
const vehicleChoiceListeners = new Set<() => void>();

export function setVehicleChoice(mapId: MapRegistryId, vehicle: VehicleKind | null): void {
  vehicleChoice = vehicle ? { mapId, vehicle } : null;
  for (const listener of vehicleChoiceListeners) listener();
}

/** The StartMenu's pick for `mapId`, or null (none, or picked for another map). */
export function getVehicleChoice(mapId: string | null | undefined): VehicleKind | null {
  return vehicleChoice && vehicleChoice.mapId === mapId ? vehicleChoice.vehicle : null;
}

export function subscribeVehicleChoice(listener: () => void): () => void {
  vehicleChoiceListeners.add(listener);
  return () => {
    vehicleChoiceListeners.delete(listener);
  };
}

/** Pin the procedural seed for this page (a `?replay=` plays its ghost's seed); null releases it. */
export function setProceduralSeedOverride(seed: number | null): void {
  overrides().seedOverride = seed !== null && Number.isFinite(seed) ? Math.floor(seed) : null;
}

/** Base seed driving procedural generation (replay pin, URL override, or default). */
export function getProceduralBaseSeed(): number {
  return overrides().seedOverride ?? parseUrlSeed() ?? DEFAULT_MAP_CONFIG.seed;
}

/**
 * Active map id shared by scoring/persistence and TrackManager defaults.
 * URL `?map=` and last-played persistence share one resolver with StartMenu.
 */
export function getActiveMapId(selection?: MapRegistryId | null): MapRegistryId {
  return resolveMapId({
    selection: selection ?? null,
    urlMap: parseUrlMapId(),
    lastPlayed: getLastMapId() ?? null,
    fallback: ACTIVE_MAP_ID,
  });
}

/** Persistence key for a Daily River run (`meander@2026-10-21:12345`): each day keeps its own best. */
export function dailyRunKey(mapId: MapRegistryId, dateKey: string): string {
  return buildRunKey(`${mapId}@${dateKey}`, getProceduralBaseSeed());
}

/**
 * An expedition's key (#684): a seed is a river of the generator's version, so a best is too
 * (`expedition~v1:12345`; `expedition~v1~a3~kayak:12345` with assists and a class of its own).
 */
export function expeditionRunKey(vehicle: VehicleKind, seed: number = getProceduralBaseSeed()): string {
  const { ghostClass } = VEHICLES[vehicle];
  return buildRunKey(`expedition~v${EXPEDITION_VERSION}${assistRunKeyTag(getRunAssistBits())}${ghostClass ? `~${ghostClass}` : ''}`, seed);
}

/**
 * Persistence key for the active map + seed (`meander:12345`), the day's key
 * on a Daily River run, or the river's (`river-<hash>:12345`) on a player river.
 * An assisted run (#558 D.2) keys apart (`meander~a3:12345`): its bests, splits
 * and PB ghost never meet an unassisted run's, nor the Daily River card's. So does
 * a vehicle with its own ghost class (`meander~kayak:12345`, #659 A.2), and a
 * taught run — a level with `lessons[]`, which carries the player back and lets
 * them wipe out on purpose (`first_descent~lesson:12345`). An expedition has its own (`expeditionRunKey`). Pass the vehicle when
 * the run is not built yet and the store still holds the last one's.
 */
export function getActiveRunKey(
  mapId: MapRegistryId = getActiveMapId(),
  vehicle: VehicleKind = useGameStore.getState().vehicleType,
): string {
  if (mapId === 'expedition') return expeditionRunKey(vehicle);
  const { ghostClass } = VEHICLES[vehicle];
  // A player's river keeps its own bests, keyed by its content hash.
  const river = getActiveUserRiver();
  const taught = river ? river.level.lessons?.length : MAP_REGISTRY[mapId].taught;
  const tag = assistRunKeyTag(getRunAssistBits()) + (ghostClass ? `~${ghostClass}` : '') + (taught ? '~lesson' : '');
  if (river) return buildRunKey(`${userRiverRunKeyId(river)}${tag}`, getProceduralBaseSeed());
  const dailyKey = getRunSession()?.conditions.dailyKey;
  if (dailyKey) return buildRunKey(`${mapId}${tag}@${dailyKey}`, getProceduralBaseSeed());
  return buildRunKey(`${mapId}${tag}`, getProceduralBaseSeed());
}
