/**
 * The vehicles a run can be played in, declared once (#656 D.2).
 *
 * A leaf with no imports, so systems/, physics/ and sim/ may read it
 * (scripts/check-dependency-direction.mjs names the exception). Adding a kind to
 * `VEHICLE_KINDS` turns every exhaustive switch and `Record<VehicleKind, …>`
 * into a type error until it says what the new vehicle does.
 */
export const VEHICLE_KINDS = ['runner', 'raft', 'kayak'] as const;

export type VehicleKind = (typeof VEHICLE_KINDS)[number];

/** For stored and shared data: a save, a ghost, a challenge, the query string. */
export function isVehicleKind(value: unknown): value is VehicleKind {
  return (VEHICLE_KINDS as readonly unknown[]).includes(value);
}
