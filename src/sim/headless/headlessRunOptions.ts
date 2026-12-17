/**
 * headlessRunOptions.ts — what a headless run is created with (createHeadlessRun.ts).
 *
 * Split out of createHeadlessRun.ts for the module cap; it re-exports the type, so importers
 * keep `import type { HeadlessRunOptions } from './createHeadlessRun'`.
 */
import type { MapRegistryId } from '../../maps/registry';
import type { QualityPreset } from '../../systems/GameState';
import type { RunConditions } from '../../systems/journey/runSessionTypes';
import type { UserRiver } from '../../systems/map/userRiverSession';
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import type { HeadlessVehicle } from './vehicle';

export interface HeadlessRunOptions {
  mapId: MapRegistryId;
  /** The run's launch hour (default: the saved preference's, i.e. the page default). */
  launchHour?: number;
  /** The day's conditions (weather script, melt); missing fields take the defaults. */
  conditions?: Partial<RunConditions>;
  /** Procedural base seed (`?seed=`; a replay's ghost carries one). */
  seed?: number;
  /** SWE budget preset (`?quality=`); the page default is medium. */
  quality?: QualityPreset;
  /** The WASM module, when the caller already holds one (a browser worker must: it cannot read files). */
  native?: WatershedNativeModule;
  /**
   * A player's river to run in place of the map's level (the Workshop's Verify river). `mapId` is
   * then its backing map, as on the page: its id, fallback progression and default vehicle.
   */
  river?: UserRiver;
  /**
   * Mount the page's static obstacle colliders (the pooled rocks and logs, `ObstacleWorld`).
   * Default off: the B pin touches none, and a run through the authored centreline does not
   * reach them. A pilot that leaves the centreline does.
   */
  obstacleColliders?: boolean;
  /**
   * The vehicle (default: the map's own when it allows only one — the delta's raft — else the
   * runner). The raft runs main-thread physics, the page's `?physicsWorker=0` path: the page's
   * default hands the body to the Rapier worker, which steps the same raft system and water force
   * one frame behind (RaftVehicle.tsx).
   */
  vehicle?: HeadlessVehicle;
  /** The survival loadout (the Start menu's pick; default the page default). */
  loadoutId?: string;
  /** Portage caches placed at launch (slot ids). */
  placedCacheIds?: string[];
  /**
   * Record this run's `.wsrun` step log (systems/runRecord/RunRecorder.ts), as a page on the
   * fixed clock does: `currentRunRecordFile` then reads it out. Default off.
   */
  recordRun?: boolean;
}
