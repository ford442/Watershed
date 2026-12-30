/**
 * simTunables.ts — the gameplay constant tables, and their fingerprint (#577 E.1, #642 A.1).
 *
 * The tables a balance run may override (`pnpm campaign --set KEY=VALUE`,
 * sim/headless/report/tunables.ts) are the numbers a run's outcome hangs on beyond its code:
 * movement, physics, the raft, the water force, the capsize and swim, the tide. A `.wsrun`
 * records `simFingerprint()` of them, so a record made under other numbers — another build's
 * tuning, or a campaign override — is refused by name ("sim constants differ") rather than
 * verified into a mismatch nobody can explain.
 *
 * Here, beside the page's system list (simSystems.ts), because the tables span constants/ and
 * vehicles/. The fingerprint reads the live objects: an override in force is in it. Headless
 * only in practice (the verifier, a recording run, `--set`): a page claims the committed copy,
 * SIM_FINGERPRINT (simFingerprint.generated.ts), because walking the tables in the player's
 * bundle would keep every field Rollup otherwise drops. simTunables.test.ts holds the two equal.
 */
import * as game from '../constants/game';
import { TIDE } from '../constants/forecast';
import { VEHICLE_TUNING } from '../constants/vehicleTuning';
import { WATER_PHYSICS } from '../constants/waterPhysics';
import { INPUT_FIXED_DT_MS } from '../input/InputFrame';
import { fnv1a32 } from '../math/hash';
import { PLAN_VERSION } from '../physics/levelWorld/planFormat';
import { RAPIER_BUILD } from '../physics/rapierBuild';
import { SIM_DT } from '../sim/core/SimCore';
import { LESSON_TUNING } from '../systems/lessons/lessonMachine';
import { SET_PIECE_TUNING } from '../systems/map/setPiece';
import { canonicalJson } from '../utils/canonicalJson';
import { BOULDER } from '../vehicles/KayakVehicle/kayakBoulders';
import {
  KAYAK,
  KAYAK_BEACHED,
  KAYAK_EDDY,
  KAYAK_EDGE,
  KAYAK_PADDLE,
  KAYAK_ROLL,
  KAYAK_WATER,
} from '../vehicles/KayakVehicle/kayakTuning';
import { SWIM, VEHICLE_MODE_TUNING } from '../vehicles/vehicleMode';

export type TunableTable = Record<string, unknown>;

/** The tables, by the export name a `--set` key starts with. */
export const SIM_TUNABLE_TABLES: Readonly<Record<string, TunableTable>> = Object.freeze({
  PHYSICS: game.PHYSICS as unknown as TunableTable,
  MOVEMENT: game.MOVEMENT as unknown as TunableTable,
  RAFT: game.RAFT as unknown as TunableTable,
  GENERATION: game.GENERATION as unknown as TunableTable,
  FLOATING_OBJECT: game.FLOATING_OBJECT as unknown as TunableTable,
  VEHICLE_TUNING: VEHICLE_TUNING as unknown as TunableTable,
  WATER_PHYSICS: WATER_PHYSICS as unknown as TunableTable,
  // `tide.amplitude` scales every authored tide (constants/forecast.ts; #624 B).
  tide: TIDE as unknown as TunableTable,
  // The raft's capsize / reboard machine and the swim (#624 A).
  vehicleMode: VEHICLE_MODE_TUNING as unknown as TunableTable,
  SWIM: SWIM as unknown as TunableTable,
  // The taught beats (systems/lessons): when a lesson passes, rewinds or ends a run.
  lessons: LESSON_TUNING as unknown as TunableTable,
  // The kayak (#659 B): hull, water on the keel, strokes, edge, roll, push-off and boulders.
  KAYAK: KAYAK as unknown as TunableTable,
  KAYAK_WATER: KAYAK_WATER as unknown as TunableTable,
  KAYAK_PADDLE: KAYAK_PADDLE as unknown as TunableTable,
  KAYAK_EDGE: KAYAK_EDGE as unknown as TunableTable,
  KAYAK_ROLL: KAYAK_ROLL as unknown as TunableTable,
  KAYAK_BEACHED: KAYAK_BEACHED as unknown as TunableTable,
  KAYAK_EDDY: KAYAK_EDDY as unknown as TunableTable,
  KAYAK_BOULDER: BOULDER as unknown as TunableTable,
  // Gravity where a level authors none (#681): a record made when it persisted is another sim.
  SET_PIECE: SET_PIECE_TUNING as unknown as TunableTable,
});

/**
 * 8-hex FNV-1a over the canonical JSON of the step lengths, the level plan's version, the solver
 * build and every table's current values. The two versions are the level's half (#657): a record
 * made over other colliders or another Rapier is refused by name as well.
 */
export function simFingerprint(): string {
  const text = canonicalJson({ simDt: SIM_DT, inputDtMs: INPUT_FIXED_DT_MS, levelPlan: PLAN_VERSION, rapier: RAPIER_BUILD, tables: SIM_TUNABLE_TABLES });
  return fnv1a32(text).toString(16).padStart(8, '0');
}
