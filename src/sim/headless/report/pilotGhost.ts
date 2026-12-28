/**
 * pilotGhost.ts — a headless run as a `.wsghost` (#577 C.3).
 *
 * What the page's `?screenshot=1` harness hands the replay smoke (`getGhostFile`, harness/
 * screenshotApi.ts), read from a headless run instead: the ghost recorder's buffer (pose, the
 * camera's heading and the input each 10 Hz window), the splits, the day's fairness key, the
 * procedural seed, the conditions and the hazard log. The file plays in the browser with
 * `?replay=<url>` like any recorded run, and back in Node through the ghost pilot.
 *
 * A pilot ghost is the pilot's, not a player's: `pilot` names who drove it, so the rival-ghost
 * work (#577 F.2) can key it apart and never mix it with player ghosts.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type { MapRegistryId } from '../../../maps/registry';
import { exportGhostToJson, type WsGhostFile } from '../../../systems/ghost/ghostExport';
import { getCurrentGhostPayload, getGhostElapsedMs } from '../../../systems/ghost/GhostRecorder';
import { currentRunFairness } from '../../../systems/ghost/raceFairness';
import { getRecordedSplits } from '../../../systems/ghost/SplitRecorder';
import { getRecordedHazardLog } from '../../../systems/hazards/hazardLog';
import { getRecordedVehicleEvents } from '../../../vehicles/vehicleModeRun';
import { getActiveConditions } from '../../../systems/journey/runSession';
import { getRunAssistBits } from '../../../systems/settings/accessRuntime';
import { getProceduralBaseSeed } from '../../../utils/runContext';
import type { HeadlessRun } from '../createHeadlessRun';
import { readHeadless } from '../stepHeadless';

/** A `.wsghost` that says which pilot drove it. */
export type PilotGhostFile = WsGhostFile & { pilot: string };

/** The run's ghost as `.wsghost` JSON, or null before the recorder took a sample. */
export function pilotGhostJson(run: HeadlessRun, pilot: string): string | null {
  return readHeadless(run, () => {
    const payload = getCurrentGhostPayload();
    if (!payload) return null;
    const mapId = run.options.mapId as MapRegistryId;
    const json = exportGhostToJson(
      mapId,
      getGhostElapsedMs(),
      payload,
      getRecordedSplits(),
      currentRunFairness(mapId),
      {
        seed: getProceduralBaseSeed(),
        vehicle: run.vehicle,
        conditions: getActiveConditions(),
        hazards: getRecordedHazardLog(),
        assists: getRunAssistBits(),
        vehicleEvents: getRecordedVehicleEvents(run.ctx.run),
      },
    );
    const file = JSON.parse(json) as PilotGhostFile;
    file.pilot = pilot;
    return JSON.stringify(file, null, 2);
  });
}
