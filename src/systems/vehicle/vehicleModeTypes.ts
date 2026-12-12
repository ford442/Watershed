/**
 * vehicleModeTypes.ts — the vehicle modes as names (#624), for the layers that may not import
 * vehicles/: the ghost file (`vehicleEvents`), the event bus, a headless report. The machine
 * itself is vehicles/vehicleMode.ts.
 */

export type VehicleMode = 'raft' | 'capsizing' | 'swimming' | 'reboarding' | 'portage';

/** Every mode a `.wsghost` may name. */
const MODE_NAME = /^(raft|capsizing|swimming|reboarding|portage)$/;

/** One transition, as a `.wsghost` carries it (codec v6): the SimCore step it was entered on. */
export interface VehicleEvent {
  /** SimCore step index (since the run's reset). */
  step: number;
  mode: VehicleMode;
}

/** A `vehicleEvents` array as a file or a save holds it: steps whole, non-negative, in order. */
export function isVehicleEventsShape(v: unknown): v is VehicleEvent[] {
  let prev = 0;
  return (
    Array.isArray(v) &&
    v.every((e: { step?: unknown; mode?: unknown } | null) => {
      const step = e?.step;
      if (!Number.isInteger(step) || (step as number) < prev || typeof e?.mode !== 'string' || !MODE_NAME.test(e.mode)) return false;
      prev = step as number;
      return true;
    })
  );
}
