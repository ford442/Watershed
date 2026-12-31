/**
 * pilot.ts — a headless driver for the runner, the raft or the kayak (#556 C, #577 C.2, #659).
 *
 * A pilot is a `HeadlessInput` (what `stepHeadless` already takes): an `InputSource` the hub
 * polls, plus the camera heading it holds. It differs from a script in one way: it reads the
 * run. Each poll it looks at the body, the live segment frames and the store, decides once, and
 * writes the frame's `moveX` / `moveY` / buttons; `look()` hands back the same decision's yaw.
 * The runner's movement is camera-relative (`buildCameraRelativeDirsInto`) and the hub's axes are
 * digital (`> AXIS_PRESSED`), so the yaw IS the steering wheel: a pilot turns by looking.
 *
 * The decision itself is a `PilotPolicy`: a function of a `PilotView` into a `PilotCommand`, both
 * preallocated and mutated in place (a policy may keep closure state: a sprint latch, a progress
 * mark). `createPilot` is the plumbing; `centreline.ts` and `ghost.ts` are the first two pilots.
 *
 * The view is the pilot's observation (#577 C.1): only what a player perceives — where they are
 * and how fast they move, the stamina bar, the river ahead (the live centreline), the water they
 * stand in (flow at the hull, as the drag and the spray tell a player) and the HUD's hazard
 * telegraphs. It holds no handle on the run, the solver or the world, and the policy files may
 * import none of them either (scripts/check-dependency-direction.mjs, "pilot observation"): this
 * file builds the view, the policies only read it.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type { InputDeviceScratch, InputSource } from '../../../input/InputHub';
import { getSegmentFrames, type SegmentFrame } from '../../../systems/map/segmentFrames';
import { useGameStore } from '../../../systems/GameState';
import { getLiveHazards, type LiveHazard } from '../../../systems/hazards/hazardLive';
import type { HeadlessRun } from '../createHeadlessRun';
import { createForkSight } from './forkSight';
import type { HeadlessInput } from '../stepHeadless';
import { getVehicleModeView } from '../../../vehicles/vehicleModeRun';
import { VEHICLE_MODE_TUNING } from '../../../vehicles/vehicleMode';
import type { VehicleMode } from '../../../systems/vehicle/vehicleModeTypes';
import { kayakRunState } from '../../../vehicles/KayakVehicle/kayakState';
import { getLessonView } from '../../../systems/lessons/lessonRun';
import type { LessonId } from '../../../systems/lessons/lessonTypes';
import { distanceToHurdle } from '../lessonSight';
import { createLessonFollower } from './student';

/** The water at the hull, as a player feels it (drag, spray, the bank they stand on). */
export interface PilotFlow {
  /** False on a dry bank or while airborne over no water. */
  wet: boolean;
  /** Surface current, m/s. */
  speed: number;
  /** Current direction (unit, horizontal; 0,0 when dry). */
  dirX: number;
  dirZ: number;
  /** Water depth at the hull, m. */
  depth: number;
}

/**
 * The raft's vehicle mode as the HUD shows it (#624 C): the capsize warning, a portage on offer,
 * and, in the water, where the hull is from the swimmer and whether the climb would start. A
 * runner run reads `raft` and nothing on offer.
 */
export interface PilotRaftMode {
  mode: VehicleMode;
  capsizeWarning: boolean;
  /** Seconds the portage on offer costs, or null with none on offer. */
  portageSeconds: number | null;
  /** In the water (swimming or climbing aboard): the body fields are the swimmer's. */
  inWater: boolean;
  /** Hull − swimmer, horizontal (m); 0 aboard. */
  toRaftX: number;
  toRaftZ: number;
  /** Within the climb's reach of the hull. */
  nearRaft: boolean;
  /** The kayak is over (the screen says so), and whether the roll prompt is up (#659). */
  upsideDown: boolean;
  rollWindow: boolean;
}

/** The lesson prompt on the HUD (systems/lessons), and the log it points at. */
export interface PilotLesson {
  id: LessonId | null;
  /** Out on purpose, not yet back. */
  bailed: boolean;
  /** Metres to the obstacle the prompt asks to jump, or null with none ahead. */
  ahead: number | null;
}

/** What a policy sees this frame: a player's observation. Fields are rewritten in place before every call. */
export interface PilotView {
  /** Body position. */
  x: number;
  y: number;
  z: number;
  /** Body velocity. */
  vx: number;
  vy: number;
  vz: number;
  /** Horizontal speed, m/s. */
  speed: number;
  /** Which way the vehicle's nose points, as a yaw (0 = −Z; the raft's hull, as the player watches it). */
  heading: number;
  /** How fast it turns, rad/s (positive turns toward −X, as `yaw`). */
  yawRate: number;
  /** Sprint stamina, 0..1 (`useGameStore.sprintStamina`). */
  stamina: number;
  /** The store's current segment index. */
  segmentIndex: number;
  /** Sim frames stepped so far (`run.clock.frame`). */
  frame: number;
  /** The live segment frames (`getSegmentFrames()`), as published by the treadmill: the river ahead. */
  frames: ReadonlyArray<SegmentFrame>;
  /** The water at the hull (the field's sample at the body, last frame). */
  readonly flow: PilotFlow;
  /** The HUD's hazards: phase, countdown, anchor, reach (`getLiveHazards()`). */
  hazards: readonly LiveHazard[];
  /** What floats near a boat: the live debris in the window (`LevelPhysicsWorld.eachDebris`). Boat runs only. */
  readonly afloat: Array<{ x: number; z: number }>;
  /** The rocks standing in a kayak run's channel (#659), as the player sees them. */
  rocks: ReadonlyArray<{ x: number; z: number; radius: number }>;
  /** The raft's mode line (#624 C). */
  readonly raftMode: PilotRaftMode;
  readonly lesson: PilotLesson;
}

/** What a policy writes: one frame of the controls (the raft reads the paddles, the runner the rest). */
export interface PilotCommand {
  /** Strafe axis, −1..1 (pressed beyond the hub's threshold). */
  moveX: number;
  /** Forward axis, −1..1. */
  moveY: number;
  /** `InputButton` bits. */
  buttons: number;
  /** Camera yaw, radians (0 faces −Z, downstream; positive turns toward −X). */
  yaw: number;
  /** Camera pitch, radians. */
  pitch: number;
  /** Raft paddles (Q / E, LT / RT), 0..1; optional — a runner policy leaves them unset (0). */
  paddleL?: number | undefined;
  paddleR?: number | undefined;
}

export type PilotPolicy = (view: PilotView, out: PilotCommand) => void;

export interface Pilot extends HeadlessInput {
  readonly name: string;
  /** The last command the pilot wrote (read-only for tests and reports). */
  readonly command: Readonly<PilotCommand>;
}

/** Yaw that faces the horizontal direction `(dx, dz)` (0 = −Z). */
export function yawToward(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz);
}

/** The HUD's mode line into `out`: the run's `vehicle-mode` slot, and the swimmer against the hull. */
function fillRaftMode(out: PilotRaftMode, run: HeadlessRun, swimmer: { translation(): { x: number; z: number } } | null): void {
  const mv = run.swimmer ? getVehicleModeView(VEHICLE_MODE_TUNING.CLIMB_SEC) : null;
  out.mode = mv?.mode ?? 'raft';
  out.capsizeWarning = mv?.capsizeWarning ?? false;
  out.portageSeconds = mv?.offer ? mv.offer.seconds : null;
  out.nearRaft = mv?.nearRaft ?? false;
  out.inWater = swimmer !== null;
  if (swimmer) {
    const s = swimmer.translation();
    const r = run.body.translation();
    out.toRaftX = r.x - s.x;
    out.toRaftZ = r.z - s.z;
  } else {
    out.toRaftX = 0;
    out.toRaftZ = 0;
  }
}

/** Build a pilot over `run` from `policy`. */
export function createPilot(run: HeadlessRun, name: string, policy: PilotPolicy): Pilot {
  const view: PilotView = {
    x: 0, y: 0, z: 0,
    vx: 0, vy: 0, vz: 0,
    speed: 0,
    heading: 0,
    yawRate: 0,
    stamina: 1,
    segmentIndex: 0,
    frame: 0,
    frames: [],
    flow: { wet: false, speed: 0, dirX: 0, dirZ: 0, depth: 0 },
    hazards: [],
    afloat: [],
    rocks: [],
    raftMode: {
      mode: 'raft', capsizeWarning: false, portageSeconds: null, inWater: false, toRaftX: 0, toRaftZ: 0,
      nearRaft: false, upsideDown: false, rollWindow: false,
    },
    lesson: { id: null, bailed: false, ahead: null },
  };
  // A prompt on the HUD is followed by every pilot; with none up this changes nothing.
  const followLesson = createLessonFollower();
  const sight = createForkSight(run);
  const command: PilotCommand = { moveX: 0, moveY: 0, buttons: 0, yaw: 0, pitch: 0 };
  const look: [number, number] = [0, 0];

  const source: InputSource = {
    id: 'scripted',
    poll(out: InputDeviceScratch) {
      // In the water the player is the swimmer: where they are, how they move; the hull is a mark.
      const swimmer = run.swimmer?.swimmer() ?? null;
      const p = (swimmer ?? run.body).translation();
      const v = (swimmer ?? run.body).linvel();
      fillRaftMode(view.raftMode, run, swimmer);
      const store = useGameStore.getState();
      view.x = p.x;
      view.y = p.y;
      view.z = p.z;
      view.vx = v.x;
      view.vy = v.y;
      view.vz = v.z;
      view.speed = Math.sqrt(v.x * v.x + v.z * v.z);
      // The nose: −Z rotated by the body (the runner's capsule is upright and never turns: 0).
      const q = run.body.rotation();
      const fx = -2 * (q.x * q.z + q.w * q.y);
      const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
      view.heading = yawToward(fx, fz);
      view.yawRate = run.body.angvel().y;
      view.stamina = store.sprintStamina;
      view.segmentIndex = store.currentSegmentIndex;
      view.frame = run.clock.frame;
      view.frames = sight(getSegmentFrames());
      const sample = run.water.last?.flow;
      const flow = view.flow;
      flow.wet = sample?.wet ?? false;
      flow.speed = sample?.speed ?? 0;
      flow.dirX = sample?.dirX ?? 0;
      flow.dirZ = sample?.dirZ ?? 0;
      flow.depth = sample?.depth ?? 0;
      view.hazards = getLiveHazards();
      if (run.swimmer) {
        view.afloat.length = 0;
        run.level.eachDebris(({ x, z }) => view.afloat.push({ x, z }));
      }
      if (run.kayak) {
        view.rocks = run.kayak.boulders();
        const phase = kayakRunState().roll.phase;
        view.raftMode.upsideDown = phase === 'capsized' || phase === 'roll-window';
        view.raftMode.rollWindow = phase === 'roll-window';
      }
      const lesson = getLessonView(run.ctx.run);
      view.lesson.id = lesson.lesson?.id ?? null;
      view.lesson.bailed = lesson.bailed;
      view.lesson.ahead = lesson.lesson ? distanceToHurdle(lesson.lesson, p) : null;
      policy(view, command);
      followLesson(view, command);
      out.moveX = command.moveX;
      out.moveY = command.moveY;
      out.buttons = command.buttons;
      out.paddleL = command.paddleL ?? 0;
      out.paddleR = command.paddleR ?? 0;
    },
    dispose() {},
  };

  return {
    name,
    source,
    command,
    look() {
      look[0] = command.yaw;
      look[1] = command.pitch;
      return look;
    },
  };
}
