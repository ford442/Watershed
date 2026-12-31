/**
 * headlessRunOptions.ts — what a headless run is created with (createHeadlessRun.ts).
 *
 * Split out of createHeadlessRun.ts for the module cap; it re-exports the type, so importers
 * keep `import type { HeadlessRunOptions } from './createHeadlessRun'`.
 */
import type { MapRegistryId } from '../../maps/registry';
import type { QualityPreset } from '../../systems/session/sessionStore';
import type { RunConditions } from '../../systems/journey/runSessionTypes';
import type { UserRiver } from '../../systems/map/userRiverSession';
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import type { Channel } from '../../systems/expedition/channelPlan';
import type { ExpeditionStart } from '../../systems/expedition/expeditionRoute';
import type { VehicleKind } from '../../vehicles/vehicleKind';

export interface HeadlessRunOptions {
  mapId: MapRegistryId;
  /** The run's launch hour (default: the saved preference's, i.e. the page default). */
  launchHour?: number | undefined;
  /** The day's conditions (weather script, melt); missing fields take the defaults. */
  conditions?: Partial<RunConditions> | undefined;
  /**
   * On the expedition: the reach it starts at (a sweep runs each alone; default the launch, as a
   * player does), and the channels its pilot steers for, fork by fork (pilots/forkSight.ts).
   */
  expedition?: (ExpeditionStart & { forks?: readonly Channel[] }) | undefined;
  /** Procedural base seed (`?seed=`; a replay's ghost carries one). */
  seed?: number | undefined;
  /** SWE budget preset (`?quality=`); the page default is medium. */
  quality?: QualityPreset | undefined;
  /** The WASM module, when the caller already holds one (a browser worker must: it cannot read files). */
  native?: WatershedNativeModule | undefined;
  /**
   * A player's river to run in place of the map's level (the Workshop's Verify river). `mapId` is
   * then its backing map, as on the page: its id, fallback progression and default vehicle.
   */
  river?: UserRiver | undefined;
  /**
   * The vehicle (default: the map's own when it allows only one — the delta's raft — else the
   * runner).
   */
  vehicle?: VehicleKind | undefined;
  /** The survival loadout (the Start menu's pick; default the page default). */
  loadoutId?: string | undefined;
  /** Portage caches placed at launch (slot ids). */
  placedCacheIds?: string[] | undefined;
  /**
   * Record this run's `.wsrun` step log (systems/runRecord/RunRecorder.ts), as a page on the
   * fixed clock does: `currentRunRecordFile` then reads it out. Default off.
   */
  recordRun?: boolean | undefined;
  /**
   * TrackManager's seamless journey: a `journeyComplete` segment calls this instead of ending the
   * run. The callee hands off with `run.handoffToMap`. Default: the run finishes there.
   */
  onSeamlessHandoff?: ((info: { segmentIndex: number; fromMapId: MapRegistryId }) => void) | undefined;
}
