/**
 * MAP_REGISTRY — single switch point for authored map content.
 *
 * Runtime map selection prefers URL `?map=` / StartMenu via `resolveMapId`
 * in `campaign.ts`. `ACTIVE_MAP_ID` remains the code-level fallback default.
 */

import type { LevelData, SegmentRange } from '../systems/map/MapSystem';
import type { BiomeId } from '../configs/biomes';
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
import { EXPEDITION_VERSION } from '../systems/expedition/expeditionVersion';
import { bundledLevel, type BundledMapId } from './levelStore';

/** Stable registry keys — declared early so MapDefinition can reference them. */
export type MapRegistryId = 'glacial' | 'lumber' | 'meander' | 'hydro' | 'delta' | 'first_descent' | 'expedition';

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
  /** A bundled map's comes from the level chunk (levelStore.ts): readable once it has loaded. */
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
  /** The level has `lessons[]`: known to the menu (run keys) without the level. */
  taught?: boolean;
  /**
   * The level grows as it is run (an expedition's, #684): it ends where its segments do, and the
   * treadmill waits there until there are more. No procedural tail, no continuation.
   */
  openEnded?: boolean;
  /**
   * Metres the river starts under its usual height. Every vehicle is put in at one point
   * (`PLAYER_SPAWN`); a river gentle enough to have its bed at that height there would start it
   * inside the ground.
   */
  launchDrop?: number;
  /**
   * What makes this map the one a run record names, where its level cannot say so: a level drawn
   * from a seed is the generator's version (`mapRevisionHash`).
   */
  revision?: string;
}

export const MAP_REGISTRY: Record<MapRegistryId, MapDefinition> = {
  glacial: {
    id: 'glacial',
    labelKey: 'map.glacial',
    label: 'Glacial Source',
    get levelData() {
      return bundledLevel('glacial');
    },
    fallbackProgression: GLACIAL_SOURCE_FALLBACK_PROGRESSION,
    startIndex: GLACIAL_SOURCE_START_INDEX,
    initialBiome: 'glacialMelt',
    allowedVehicles: ['runner'],
    difficulty: 'intermediate',
    estimatedDurationSec: 240,
    nextMapId: 'lumber',
    continuation: {
      mapId: 'lumber',
      get levelData() {
        return bundledLevel('lumber');
      },
      startIndex: 0,
    },
  },
  lumber: {
    id: 'lumber',
    labelKey: 'map.lumber',
    label: 'Lumber Flume',
    get levelData() {
      return bundledLevel('lumber');
    },
    fallbackProgression: LUMBER_FLUME_FALLBACK_PROGRESSION,
    startIndex: LUMBER_FLUME_START_INDEX,
    initialBiome: 'lumberFlume',
    difficulty: 'intermediate',
    estimatedDurationSec: 280,
    unlockAfter: 'glacial',
    nextMapId: 'meander',
    continuation: {
      mapId: 'meander',
      get levelData() {
        return bundledLevel('meander');
      },
      startIndex: 0,
    },
  },
  meander: {
    id: 'meander',
    labelKey: 'map.meander',
    label: 'Meander to Waterfall',
    get levelData() {
      return bundledLevel('meander');
    },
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
    get levelData() {
      return bundledLevel('hydro');
    },
    fallbackProgression: HYDRO_DAM_FALLBACK_PROGRESSION,
    startIndex: HYDRO_DAM_START_INDEX,
    initialBiome: 'hydroDam',
    difficulty: 'advanced',
    estimatedDurationSec: 300,
    unlockAfter: 'meander',
    nextMapId: 'delta',
    continuation: {
      mapId: 'delta',
      get levelData() {
        return bundledLevel('delta');
      },
      startIndex: DELTA_RAPIDS_CONTINUED_START_INDEX,
    },
  },
  delta: {
    id: 'delta',
    labelKey: 'map.delta',
    label: 'River Delta',
    get levelData() {
      return bundledLevel('delta');
    },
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
    get levelData() {
      return bundledLevel('first_descent');
    },
    fallbackProgression: FIRST_DESCENT_FALLBACK_PROGRESSION,
    startIndex: 0,
    initialBiome: 'canyonSummer',
    difficulty: 'beginner',
    estimatedDurationSec: 90,
    menuHidden: true,
    taught: true,
  },
  // The river with no end (systems/expedition/): its level is drawn from the run's seed.
  expedition: {
    id: 'expedition',
    labelKey: 'map.expedition',
    label: 'Expedition',
    get levelData() {
      return bundledLevel('expedition');
    },
    fallbackProgression: [],
    startIndex: 0,
    initialBiome: 'glacialMelt',
    menuHidden: true,
    openEnded: true,
    launchDrop: 1.5,
    revision: `expedition-v${EXPEDITION_VERSION}`,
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

/** The maps whose level is a file: every one but an expedition's, which is drawn as it is run. */
export function authoredMapIds(): BundledMapId[] {
  return mapRegistryIds().filter((id): id is BundledMapId => !MAP_REGISTRY[id].openEnded);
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
