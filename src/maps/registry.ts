/**
 * MAP_REGISTRY — single switch point for authored map content.
 *
 * Runtime map selection prefers URL `?map=` / StartMenu via `resolveMapId`
 * in `campaign.ts`. `ACTIVE_MAP_ID` remains the code-level fallback default.
 */

import type { LevelData, SegmentRange } from '../systems/map/MapSystem';
import type { BiomeId } from '../configs/biomes';
import glacialLevel from './glacial_source.json';
import meanderLevel from './meander_to_waterfall.json';
import deltaLevel from './delta_rapids.json';
import lumberLevel from './lumber_flume.json';
import hydroLevel from './hydro_dam.json';
import firstDescentLevel from './first_descent.json';
import { FIRST_DESCENT_FALLBACK_PROGRESSION } from './first_descent';
import {
  GLACIER_START_INDEX,
  MEANDER_FALLBACK_PROGRESSION,
} from './meander_to_waterfall';
import {
  DELTA_RAPIDS_FALLBACK_PROGRESSION,
  DELTA_RAPIDS_START_INDEX,
  DELTA_RAPIDS_CONTINUED_START_INDEX,
} from './delta_rapids';
import {
  GLACIAL_SOURCE_START_INDEX,
  GLACIAL_SOURCE_FALLBACK_PROGRESSION,
} from './glacial_source';
import {
  LUMBER_FLUME_START_INDEX,
  LUMBER_FLUME_FALLBACK_PROGRESSION,
} from './lumber_flume';
import {
  HYDRO_DAM_START_INDEX,
  HYDRO_DAM_FALLBACK_PROGRESSION,
} from './hydro_dam';
import { VEHICLE_KINDS, type VehicleKind } from '../vehicles/vehicleKind';
import { VEHICLES } from '../vehicles/registry';

/** Stable registry keys — declared early so MapDefinition can reference them. */
export type MapRegistryId = 'glacial' | 'lumber' | 'meander' | 'hydro' | 'delta' | 'first_descent';

export interface MapContinuation {
  /** Campaign target map when this map's journey completes (or for UI labels). */
  mapId?: MapRegistryId;
  levelData: LevelData;
  /** Segment index in the continuation map to use when the primary map is exhausted. */
  startIndex?: number;
}

export interface MapDefinition {
  id: string;
  /** English name, for code that is not player UI (the Workshop, logs). Players see `labelKey`. */
  label: string;
  /**
   * Catalog key of the display name (#566); `mapLabel(id)` in src/i18n resolves it.
   * Absent on a player's river, whose `label` is the player's own text.
   */
  labelKey?: `map.${MapRegistryId}`;
  levelData: LevelData;
  fallbackProgression: SegmentRange[];
  startIndex: number;
  initialBiome: BiomeId;
  /** Authored difficulty label for StartMenu. */
  difficulty?: string | undefined;
  /** Estimated run length in seconds (StartMenu). */
  estimatedDurationSec?: number;
  /**
   * Soft-lock prerequisite — map is marked locked until this id is in
   * `completedMaps`. Selection remains allowed (AC: pick any registered map).
   */
  unlockAfter?: MapRegistryId;
  /**
   * Explicit campaign next map after `journeyComplete`.
   * Falls back to `continuation.mapId` when omitted.
   */
  nextMapId?: MapRegistryId;
  /**
   * Preferred vehicle when this map becomes active (URL `?vehicle=` still wins
   * at boot; segment `forceVehicle` can override mid-run).
   */
  preferredVehicle?: VehicleKind;
  /**
   * Vehicles a player may pick for this map in the StartMenu. Omitted = both.
   * A single entry is a map that forces it (the glacial tube is a runner
   * course; the delta is a raft finale). `?vehicle=` still wins at boot.
   */
  allowedVehicles?: ReadonlyArray<VehicleKind>;
  /** Optional second authored map chained after primary segments are exhausted. */
  continuation?: MapContinuation;
  /**
   * When true, the map is reachable via `?map=` deep link but omitted from the
   * StartMenu campaign list (e.g. interstitial "Map 0.5" experiments outside the
   * glacial → meander → delta chain).
   */
  menuHidden?: boolean;
}

/**
 * Bundled map JSON is schema-checked by `registry.contract.test.ts` (every entry, continuations
 * included) rather than at import: validating here put the precompiled level validator on the
 * boot path (#485). User-authored levels still go through `assertLevelData`.
 */
const bundledLevel = (raw: unknown): LevelData => raw as LevelData;

export const MAP_REGISTRY: Record<MapRegistryId, MapDefinition> = {
  glacial: {
    id: 'glacial',
    labelKey: 'map.glacial',
    label: 'Glacial Source',
    levelData: bundledLevel(glacialLevel),
    fallbackProgression: GLACIAL_SOURCE_FALLBACK_PROGRESSION,
    startIndex: GLACIAL_SOURCE_START_INDEX,
    initialBiome: 'glacialMelt',
    allowedVehicles: ['runner'],
    difficulty: 'intermediate',
    estimatedDurationSec: 240,
    nextMapId: 'lumber',
    continuation: {
      mapId: 'lumber',
      levelData: bundledLevel(lumberLevel),
      startIndex: 0,
    },
  },
  lumber: {
    id: 'lumber',
    labelKey: 'map.lumber',
    label: 'Lumber Flume',
    levelData: bundledLevel(lumberLevel),
    fallbackProgression: LUMBER_FLUME_FALLBACK_PROGRESSION,
    startIndex: LUMBER_FLUME_START_INDEX,
    initialBiome: 'lumberFlume',
    difficulty: 'intermediate',
    estimatedDurationSec: 280,
    unlockAfter: 'glacial',
    nextMapId: 'meander',
    continuation: {
      mapId: 'meander',
      levelData: bundledLevel(meanderLevel),
      startIndex: 0,
    },
  },
  meander: {
    id: 'meander',
    labelKey: 'map.meander',
    label: 'Meander to Waterfall',
    levelData: bundledLevel(meanderLevel),
    fallbackProgression: MEANDER_FALLBACK_PROGRESSION,
    startIndex: GLACIER_START_INDEX,
    initialBiome: 'canyonSummer',
    difficulty: 'beginner',
    estimatedDurationSec: 480,
    unlockAfter: 'lumber',
    nextMapId: 'hydro',
  },
  hydro: {
    id: 'hydro',
    labelKey: 'map.hydro',
    label: 'Hydro-Dam',
    levelData: bundledLevel(hydroLevel),
    fallbackProgression: HYDRO_DAM_FALLBACK_PROGRESSION,
    startIndex: HYDRO_DAM_START_INDEX,
    initialBiome: 'hydroDam',
    difficulty: 'advanced',
    estimatedDurationSec: 300,
    unlockAfter: 'meander',
    nextMapId: 'delta',
    continuation: {
      mapId: 'delta',
      levelData: bundledLevel(deltaLevel),
      startIndex: DELTA_RAPIDS_CONTINUED_START_INDEX,
    },
  },
  delta: {
    id: 'delta',
    labelKey: 'map.delta',
    label: 'River Delta',
    levelData: bundledLevel(deltaLevel),
    fallbackProgression: DELTA_RAPIDS_FALLBACK_PROGRESSION,
    startIndex: DELTA_RAPIDS_START_INDEX,
    initialBiome: 'delta',
    difficulty: 'intermediate',
    estimatedDurationSec: 360,
    unlockAfter: 'hydro',
    preferredVehicle: 'raft',
    allowedVehicles: ['raft'],
  },
  // The taught reach (maps/first_descent.ts): off the campaign list and out of its chain.
  first_descent: {
    id: 'first_descent',
    labelKey: 'map.first_descent',
    label: 'First Descent',
    levelData: bundledLevel(firstDescentLevel),
    fallbackProgression: FIRST_DESCENT_FALLBACK_PROGRESSION,
    startIndex: 0,
    initialBiome: 'canyonSummer',
    difficulty: 'beginner',
    estimatedDurationSec: 90,
    menuHidden: true,
  },
};

/**
 * Code-level fallback when URL / menu / last-played are absent. Must be the
 * campaign's first map (no `unlockAfter`): a fresh player lands on it, and the
 * start menu marks any soft-locked map "Locked".
 */
export const ACTIVE_MAP_ID: MapRegistryId = 'glacial';

/**
 * Stable registry id list in object-key order.
 * intentional: Object.keys loses keyof — single cast at the registry boundary.
 */
export function mapRegistryIds(): MapRegistryId[] {
  return Object.keys(MAP_REGISTRY) as Array<keyof typeof MAP_REGISTRY>;
}

/** True when `value` is a key of MAP_REGISTRY. */
export function isMapRegistryId(value: string | null | undefined): value is MapRegistryId {
  return typeof value === 'string' && value in MAP_REGISTRY;
}

export function getMapDefinition(mapId: MapRegistryId = ACTIVE_MAP_ID): MapDefinition {
  return MAP_REGISTRY[mapId];
}

export function getActiveMap(): MapDefinition {
  return getMapDefinition(ACTIVE_MAP_ID);
}

/** The vehicles a player may pick for `mapId` (both unless the map forces one). */
export function allowedVehiclesForMap(mapId: MapRegistryId): ReadonlyArray<VehicleKind> {
  // A vehicle behind an unlock is never a map's own offer (systems/journey/vehicleAccess adds it).
  return MAP_REGISTRY[mapId].allowedVehicles ?? VEHICLE_KINDS.filter((kind) => VEHICLES[kind].unlock === null);
}

/** Resolve `?map=` URL tokens (and registry ids) to a MapRegistryId. */
export function resolveMapRegistryId(raw: string | null | undefined): MapRegistryId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (key === 'lumber' || key === 'lumberflume' || key === 'flume') return 'lumber';
  if (key === 'glacial' || key === 'glacier') return 'glacial';
  if (key === 'hydro' || key === 'hydrodam' || key === 'dam') return 'hydro';
  if (key === 'delta') return 'delta';
  if (key === 'meander') return 'meander';
  if (isMapRegistryId(key)) return key;
  return null;
}
