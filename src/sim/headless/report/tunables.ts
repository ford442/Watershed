/**
 * tunables.ts — `--set KEY=VALUE` for a balance run (#577 E.1).
 *
 * A key names a numeric field of one of the gameplay constant tables, by its export name and
 * path: `MOVEMENT.SLIDE_SPEED_BOOST`, `PHYSICS.GRAVITY`, `VEHICLE_TUNING.<…>`,
 * `WATER_PHYSICS.<…>`, `tide.amplitude` (a scale on every map's tide), and the raft's capsize and
 * swim (#624: `vehicleMode.CAPSIZE_ROLL_DEG`, `SWIM.BREATH_SEC`, …). The tables are `as const` (read-only to the type checker, plain objects at
 * run time), so an override writes the live object every importer reads — a process-wide change,
 * which is why the campaign CLI applies overrides inside its own worker and `applyTunables`
 * hands back the restore.
 *
 * Caveat, said where it bites: a module that copied a value into its own module-level constant
 * at import (`const BOOST = MOVEMENT.SLIDE_SPEED_BOOST`) does not see an override. Overrides are
 * applied before any run is built, so a value read on use (the usual pattern in the steps) does.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import * as game from '../../../constants/game';
import { TIDE } from '../../../constants/forecast';
import { VEHICLE_TUNING } from '../../../constants/vehicleTuning';
import { WATER_PHYSICS } from '../../../constants/waterPhysics';
import { VEHICLE_MODE_TUNING } from '../../../vehicles/vehicleMode';
import { SWIM } from '../../../vehicles/swimmer/swimmerPhysics';

type Table = Record<string, unknown>;

/** The tables an override may write, by export name. */
const TABLES: Readonly<Record<string, Table>> = Object.freeze({
  PHYSICS: game.PHYSICS as unknown as Table,
  MOVEMENT: game.MOVEMENT as unknown as Table,
  RAFT: game.RAFT as unknown as Table,
  GENERATION: game.GENERATION as unknown as Table,
  FLOATING_OBJECT: game.FLOATING_OBJECT as unknown as Table,
  VEHICLE_TUNING: VEHICLE_TUNING as unknown as Table,
  WATER_PHYSICS: WATER_PHYSICS as unknown as Table,
  // `tide.amplitude` scales every authored tide (constants/forecast.ts; #624 B).
  tide: TIDE as unknown as Table,
  // The raft's capsize / reboard machine and the swim (#624 A).
  vehicleMode: VEHICLE_MODE_TUNING as unknown as Table,
  SWIM: SWIM as unknown as Table,
});

/** The tables `--set` accepts. */
export function tunableTables(): string[] {
  return Object.keys(TABLES);
}

/** The object holding the field `key` names, and the field's name; throws on anything but a number. */
function resolve(key: string): { holder: Table; field: string } {
  const parts = key.split('.');
  const table = TABLES[parts[0]];
  if (!table || parts.length < 2) {
    throw new Error(`--set ${key}: unknown table (one of ${tunableTables().join(', ')})`);
  }
  let holder: Table = table;
  for (const part of parts.slice(1, -1)) {
    const next = holder[part];
    if (typeof next !== 'object' || next === null) throw new Error(`--set ${key}: no table at '${part}'`);
    holder = next as Table;
  }
  const field = parts[parts.length - 1];
  if (typeof holder[field] !== 'number') throw new Error(`--set ${key}: not a numeric field`);
  return { holder, field };
}

/** The current value of `key`. */
export function readTunable(key: string): number {
  const { holder, field } = resolve(key);
  return holder[field] as number;
}

/** Write every override; returns the function that puts the old values back. */
export function applyTunables(overrides: Readonly<Record<string, number>>): () => void {
  const undo: Array<() => void> = [];
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (!Number.isFinite(value)) throw new Error(`--set ${key}: ${value} is not a finite number`);
      const { holder, field } = resolve(key);
      const old = holder[field];
      holder[field] = value;
      undo.push(() => {
        holder[field] = old;
      });
    }
  } catch (error) {
    for (const fn of undo.reverse()) fn();
    throw error;
  }
  return () => {
    for (const fn of undo.reverse()) fn();
  };
}
