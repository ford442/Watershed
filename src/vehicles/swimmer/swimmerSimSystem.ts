/**
 * swimmerSimSystem.ts — capsize, swim, reboard and portage as a SimCore system (#624 A).
 *
 * `vehicle-swimmer`, right after the raft's step (95) — after the world step, so it reads the
 * hull where Rapier just left it. Registered beside `vehicle-raft` by its host (RaftVehicle, a
 * headless raft run), never alone. Each `SIM_DT` it:
 *
 *   1. observes the hull (tilt, the upward kick inside an active hazard's reach, the grace after
 *      a nearby telegraph), the swimmer (distance and speed to the hull) and the input, and steps
 *      the vehicle-mode machine (vehicleMode.ts) in the run's `vehicle-mode` slot;
 *   2. acts on a transition: on the flip it turns the hull over and puts the swimmer in the water
 *      beside it; on the climb aboard it removes the swimmer and rights the hull; on a portage
 *      it carries the hull along the bank and sets it down past the span; each one is logged
 *      (`{ step, mode }`, the ghost's `vehicleEvents`) and emitted (`vehicle-mode`);
 *   3. runs the mode: the swimmer's kick, strokes, tether and meters; the carry's pose.
 *
 * The raft's own step reads the mode (vehicleModeRun.getVehicleMode): it paddles only aboard.
 * A wipeout (the swim lost) is the respawn's to undo: a run reset puts the player back aboard.
 */
import type { SimSystem, SimContext } from '../../sim/core/SimCore';
import type { Run } from '../../sim/core/runScope';
import { createPlayerControls, fillPlayerControls, type PlayerControls } from '../../input/playerControls';
import type { QuatLike, RapierBody, Vec3Like } from '../../physics/rapierTypes';
import { gameEvents } from '../../systems/events/GameEvents';
import { takeLessonBail } from '../../systems/lessons/lessonRun';
import { getLiveHazards } from '../../systems/hazards/hazardLive';
import { getActiveGameplayProfile } from '../../systems/gameplay/activeGameplayProfile';
import { getRunMap, publishRaftSurvival } from '../../systems/journey/runSession';
import { getSegmentFrame, type SegmentFrame } from '../../systems/map/segmentFrames';
import { getLiveAssists } from '../../systems/settings/accessRuntime';
import { getVehicleWaterLevel } from '../../systems/water/vehicleWaterDatum';
import { setVehicleAboard } from '../../systems/vehicle/vehicleAboard';
import { getRegisteredBathymetrySource, sampleWaterSheetY } from '../../systems/water/bathymetrySampler';
import { registerFloatingWaterBody, unregisterFloatingWaterBody } from '../../systems/water/WaterForceRegistry';
import {
  boardVehicleMode,
  createVehicleModeInputs,
  SWIM,
  VEHICLE_MODE_TUNING,
  stepVehicleMode,
  type VehicleModeStepResult,
  type VehicleModeTransition,
} from '../vehicleMode';
import { recordVehicleEvent, resetVehicleModeRun, vehicleModeRun, type VehicleModeRunState } from '../vehicleModeRun';
import { SWIMMER_BODY, SWIMMER_RAPIER_MASS } from './swimmerBody';
import { addTetherDeltaV, stepSwimMeters, swimColdness, swimDeltaV, type SwimInput } from './swimmerPhysics';
import { carryPointInto, portageOnOffer, portageSpans, type PortageSpan } from './portage';

export const SWIMMER_SIM_ORDER = 96;
export const SWIMMER_SIM_ID = 'vehicle-swimmer';

export interface SwimmerSimBinding {
  /** The raft's body (null before it exists: nothing steps). */
  getRaftBody(): RapierBody | null;
  /** Make the swimmer's body (the host's world) at `at`, moving at `vel`. */
  spawnSwimmer(at: Vec3Like, vel: Vec3Like): RapierBody;
  /** Remove the body `spawnSwimmer` made. */
  removeSwimmer(body: RapierBody): void;
  /**
   * Put the hull at a pose, still (default: the body). The page's Rapier-worker raft posts it to
   * the worker as well, which owns the body there.
   */
  setRaftPose?(body: RapierBody, pos: Vec3Like, rot: QuatLike): void;
  /** The live segment frame (default: segmentFrames.getSegmentFrame). */
  frameOf?(index: number): SegmentFrame | null;
  /**
   * A vehicle that decides for itself when the player is thrown out (the kayak's missed roll,
   * #659 B): true once, on the step it happens. With this set, the hull's tilt and hazard kicks
   * do not capsize it here — the vehicle reads those itself.
   */
  takeOverboard?(): boolean;
}

export interface SwimmerSimSystem extends SimSystem {
  /** The swimmer's body while the player is in the water, else null (the camera follows it). */
  swimmer(): RapierBody | null;
  /** Remove the swimmer's body, if any (the host's unmount, after unregistering). */
  dispose(): void;
}

const ZERO: Vec3Like = { x: 0, y: 0, z: 0 };

/** The default `setRaftPose`: the body, still. */
export function poseRaftBody(body: RapierBody, pos: Vec3Like, rot: QuatLike): void {
  body.setTranslation(pos, true);
  body.setRotation(rot, true);
  body.setLinvel(ZERO, true);
  body.setAngvel(ZERO, true);
}

/** Tilt of the hull's up axis from world up (rad): 0 upright, π upside down. */
export function hullTilt(q: QuatLike): number {
  const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
  return Math.acos(Math.max(-1, Math.min(1, upY)));
}

/**
 * The staged surface over the swimmer: the river sheet there, plus the stage offset the hull's
 * datum measured over the raft (vehicleWaterDatum: sheet + SWE stage, a tide or a pulse). Null
 * where no segment covers the swimmer or before the first force frame.
 */
function swimmerWaterLevel(s: Vec3Like, raft: Vec3Like): number | null {
  const sheet = sampleWaterSheetY(s.x, s.z);
  const datum = getVehicleWaterLevel();
  if (sheet === null || datum === null) return sheet;
  const raftSheet = sampleWaterSheetY(raft.x, raft.z);
  return raftSheet === null ? sheet : sheet + (datum - raftSheet);
}

/** The canyon floor under (x, z) on the player's segment or a neighbour (the lowest), or null. */
function floorYNear(segmentIndex: number, x: number, z: number): number | null {
  let best: number | null = null;
  for (let id = segmentIndex - 1; id <= segmentIndex + 1; id += 1) {
    const source = getRegisteredBathymetrySource(id);
    if (!source || !(z >= source.minZ && z <= source.maxZ)) continue;
    const path = source.samplePathY(x, z);
    const floor = source.sampleFloorHeight(x, z);
    if (path === null || floor === null) continue;
    if (best === null || path + floor < best) best = path + floor;
  }
  return best;
}

/** Yaw of the hull's forward (−z) axis, into `out` as a pure-yaw quaternion; `flipped` rolls it over. */
function yawQuatInto(q: QuatLike, flipped: boolean, out: QuatLike): QuatLike {
  // Forward = q · (0, 0, −1).
  const fx = -2 * (q.x * q.z + q.w * q.y);
  const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
  const yaw = Math.hypot(fx, fz) < 1e-6 ? 0 : Math.atan2(-fx, -fz);
  const s = Math.sin(yaw / 2);
  const c = Math.cos(yaw / 2);
  // Pure yaw (0, s, 0, c); rolled over about the forward axis: yaw · (0, 0, 1, 0) = (s, 0, c, 0).
  if (flipped) {
    out.x = s;
    out.y = 0;
    out.z = c;
    out.w = 0;
  } else {
    out.x = 0;
    out.y = s;
    out.z = 0;
    out.w = c;
  }
  return out;
}

export function createSwimmerSimSystem(binding: SwimmerSimBinding): SwimmerSimSystem {
  const frameOf = binding.frameOf ?? getSegmentFrame;
  const setRaftPose = binding.setRaftPose ?? poseRaftBody;
  const controls: PlayerControls = createPlayerControls();
  const inputs = createVehicleModeInputs();
  const result: VehicleModeStepResult = { transition: null, cueRaised: false };
  const swimInput: SwimInput = { moveX: 0, moveY: 0, stroke: false };
  const dv: Vec3Like = { x: 0, y: 0, z: 0 };
  const point: Vec3Like = { x: 0, y: 0, z: 0 };
  const rot: QuatLike = { x: 0, y: 0, z: 0, w: 1 };

  let swimmer: RapierBody | null = null;
  let strokeCooldown = 0;
  let prevRaftVy = 0;
  let prevJump = false;
  let wasWipeout = false;
  /** The run's portages (read once a run: the map does not change under it). */
  let spans: PortageSpan[] | null = null;
  let carrying: PortageSpan | null = null;

  const dropSwimmer = () => {
    if (!swimmer) return;
    unregisterFloatingWaterBody(swimmer.handle);
    binding.removeSwimmer(swimmer);
    swimmer = null;
  };

  const spawnBeside = (raft: RapierBody) => {
    const p = raft.translation();
    const q = raft.rotation();
    // The raft's right (forward × up), 1.2 m out: the player went over the side.
    const fx = -2 * (q.x * q.z + q.w * q.y);
    const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
    const f = Math.hypot(fx, fz) || 1;
    point.x = p.x + (-fz / f) * 1.2;
    point.y = p.y + 0.2;
    point.z = p.z + (fx / f) * 1.2;
    const body = binding.spawnSwimmer(point, raft.linvel());
    swimmer = body;
    strokeCooldown = 0;
    registerFloatingWaterBody(body.handle, {
      handle: body.handle,
      translation: () => body.translation(),
      linvel: () => body.linvel(),
      applyImpulse: (impulse, wake) => body.applyImpulse(impulse, wake),
      mass: SWIMMER_BODY.MASS,
      volume: SWIMMER_BODY.VOLUME,
      dragCoefficient: SWIMMER_BODY.DRAG_COEFFICIENT,
      frontalArea: SWIMMER_BODY.FRONTAL_AREA,
      sideArea: SWIMMER_BODY.FRONTAL_AREA,
    });
  };

  /** Turn the hull upright where it floats (the climb aboard, a reset). */
  const rightRaft = (raft: RapierBody) => {
    const p = raft.translation();
    point.x = p.x;
    point.y = p.y + 0.3;
    point.z = p.z;
    setRaftPose(raft, point, yawQuatInto(raft.rotation(), false, rot));
  };

  const act = (ctx: SimContext, rs: VehicleModeRunState, raft: RapierBody, t: VehicleModeTransition) => {
    switch (t.to) {
      case 'capsizing':
        // The tip's sound and its caption ("Raft capsized").
        gameEvents.emit('raft-tip', undefined);
        break;
      case 'swimming':
        if (t.cause === 'flipped') {
          setRaftPose(raft, raft.translation(), yawQuatInto(raft.rotation(), true, rot));
          spawnBeside(raft);
          rs.meters.breath = 1;
          rs.meters.cold = 0;
        }
        break;
      case 'raft':
        if (t.cause === 'climbed') {
          dropSwimmer();
          rightRaft(raft);
          gameEvents.emit('raft-splash', { intensity: 0.6 });
        } else if (t.cause === 'carried' && carrying) {
          const frame = frameOf(carrying.segmentIndex);
          if (frame) setRaftPose(raft, carryPointInto(frame, carrying, 1, point), yawQuatInto(raft.rotation(), false, rot));
          carrying = null;
        }
        break;
      case 'portage':
        carrying = rs.offer ? spans?.find((s) => s.segmentIndex === rs.offer!.segmentIndex) ?? null : null;
        break;
      case 'reboarding':
        break;
    }
    recordVehicleEvent(rs, ctx.stepIndex, t.to);
    gameEvents.emit('vehicle-mode', { from: t.from, to: t.to, cause: t.cause, segmentIndex: ctx.segmentIndex });
  };

  /** Hazard observations for the hull at `p`: the upward kick inside an active reach, and the grace. */
  const observeHazards = (p: Vec3Like, vy: number) => {
    inputs.hazardKick = 0;
    inputs.hazardGrace = false;
    const kick = Math.max(0, vy - prevRaftVy);
    for (const h of getLiveHazards()) {
      if (h.phase !== 'active' || !h.anchor) continue;
      const dx = p.x - h.anchor[0];
      const dz = p.z - h.anchor[2];
      if (dx * dx + dz * dz > h.radius * h.radius) continue;
      const elapsed = (h.phaseSeconds ?? 0) - (h.secondsLeft ?? 0);
      if (elapsed < VEHICLE_MODE_TUNING.HAZARD_GRACE_SEC) inputs.hazardGrace = true;
      else inputs.hazardKick = Math.max(inputs.hazardKick, kick);
    }
  };

  const stepSwim = (ctx: SimContext, rs: VehicleModeRunState, raft: RapierBody, dt: number) => {
    if (!swimmer) return;
    const s = swimmer.translation();
    const r = raft.translation();
    const dx = r.x - s.x;
    const dz = r.z - s.z;
    const d = Math.hypot(dx, dz);
    const nonLethal = getLiveAssists().nonLethal;
    if (rs.machine.mode === 'reboarding') {
      // Climbing: holding on to the hull, carried with it.
      const sv = swimmer.linvel();
      const rv = raft.linvel();
      dv.x = rv.x - sv.x;
      dv.y = 0;
      dv.z = rv.z - sv.z;
    } else {
      swimInput.moveX = ctx.input.moveX;
      swimInput.moveY = ctx.input.moveY;
      swimInput.stroke = controls.stroke || controls.paddleLeft || controls.paddleRight;
      strokeCooldown = swimDeltaV(swimInput, d > 1e-3 ? dx / d : 0, d > 1e-3 ? dz / d : 0, strokeCooldown, dt, dv);
      if (nonLethal) addTetherDeltaV(dx, dz, dt, dv);
    }
    if (dv.x !== 0 || dv.z !== 0) {
      dv.x *= SWIMMER_RAPIER_MASS;
      dv.y = 0;
      dv.z *= SWIMMER_RAPIER_MASS;
      swimmer.applyImpulse(dv, true);
    }
    // Soaked: the survival layer counts the player in the water whatever the hull is doing.
    publishRaftSurvival(true);
    const level = swimmerWaterLevel(s, r);
    // Touching the floor the swimmer stands (shallows, a bar, the bank): the head is out.
    const floor = floorYNear(ctx.segmentIndex, s.x, s.z);
    const standing = floor !== null && s.y - SWIMMER_BODY.RADIUS - floor < SWIM.STAND_CLEARANCE;
    const headUnder = level !== null && !standing && s.y + SWIM.HEAD_HEIGHT < level;
    const lost = stepSwimMeters(rs.meters, headUnder, swimColdness(getActiveGameplayProfile().ambientTemp), nonLethal, dt);
    if (lost) ctx.game.state().setIsWipeout(true);
  };

  const stepCarry = (rs: VehicleModeRunState, raft: RapierBody) => {
    const span = carrying;
    const frame = span ? frameOf(span.segmentIndex) : null;
    if (!span || !frame) return;
    const m = rs.machine;
    const progress = m.portageSeconds > 0 ? m.modeTime / m.portageSeconds : 1;
    setRaftPose(raft, carryPointInto(frame, span, Math.min(progress, 0.999), point), yawQuatInto(raft.rotation(), false, rot));
  };

  /** The system's own carry-over cleared, the swimmer gone, the hull upright. */
  const clearLocal = (rs: VehicleModeRunState, raft: RapierBody | null) => {
    const wasAboard = rs.machine.mode === 'raft';
    dropSwimmer();
    if (!wasAboard && raft) rightRaft(raft);
    strokeCooldown = 0;
    prevJump = false;
    carrying = null;
  };

  /** A run reset (restart, headless reset): aboard, with an empty log. */
  const resetRun = (run: Run | undefined, raft: RapierBody | null) => {
    const rs = vehicleModeRun(run);
    clearLocal(rs, raft);
    resetVehicleModeRun(rs);
    setVehicleAboard(true, run);
    spans = null;
  };

  /** A respawn mid-run (the page's checkpoint): aboard again, logged, the counts kept. */
  const reboardAfterWipeout = (ctx: SimContext, rs: VehicleModeRunState, raft: RapierBody) => {
    const from = rs.machine.mode;
    clearLocal(rs, raft);
    boardVehicleMode(rs.machine);
    setVehicleAboard(true, ctx.run);
    rs.meters.breath = 1;
    rs.meters.cold = 0;
    rs.offer = null;
    rs.near = false;
    recordVehicleEvent(rs, ctx.stepIndex, 'raft');
    gameEvents.emit('vehicle-mode', { from, to: 'raft', cause: 'reset', segmentIndex: ctx.segmentIndex });
  };

  return {
    id: SWIMMER_SIM_ID,
    order: SWIMMER_SIM_ORDER,
    swimmer: () => swimmer,
    dispose: dropSwimmer,
    reset(ctx) {
      resetRun(ctx.run, binding.getRaftBody());
      wasWipeout = false;
    },
    step(ctx, dt) {
      const raft = binding.getRaftBody();
      if (!raft) return;
      const rs = vehicleModeRun(ctx.run);
      const game = ctx.game.state();
      // Out of a wipeout without a run reset (the page's checkpoint respawn): back aboard.
      if (wasWipeout && !game.isWipeout && rs.machine.mode !== 'raft') reboardAfterWipeout(ctx, rs, raft);
      wasWipeout = game.isWipeout;
      if (game.isWipeout || game.isPaused) return;

      fillPlayerControls(ctx.input, false, controls);
      const p = raft.translation();
      const v = raft.linvel();
      spans ??= portageSpans(getRunMap().levelData);

      inputs.dt = dt;
      if (binding.takeOverboard) {
        inputs.rollRad = 0;
        inputs.hazardKick = 0;
        inputs.hazardGrace = false;
        inputs.overboard = binding.takeOverboard();
      } else {
        inputs.rollRad = hullTilt(raft.rotation());
        observeHazards(p, v.y);
        prevRaftVy = v.y;
        // A lesson's "go over on purpose" (the kayak takes its own).
        inputs.overboard = takeLessonBail(ctx.run);
      }
      if (swimmer) {
        const s = swimmer.translation();
        const sv = swimmer.linvel();
        const t = VEHICLE_MODE_TUNING;
        const dx = s.x - p.x;
        const dz = s.z - p.z;
        const rel = Math.hypot(sv.x - v.x, sv.z - v.z);
        // Once climbing, a hand on the hull: the reach widens, so a bob does not let go.
        const reach = rs.machine.mode === 'reboarding' ? t.REBOARD_DISTANCE * 1.5 : t.REBOARD_DISTANCE;
        inputs.swimmerNear = dx * dx + dz * dz <= reach * reach && rel <= t.REBOARD_REL_SPEED;
      } else {
        inputs.swimmerNear = false;
      }
      rs.near = inputs.swimmerNear;
      inputs.climbHeld = controls.climb;
      const offer = rs.machine.mode === 'raft' && spans.length > 0 ? portageOnOffer(spans, p, frameOf, point) : null;
      if ((offer?.segmentIndex ?? null) !== (rs.offer?.segmentIndex ?? null)) {
        rs.offer = offer ? { segmentIndex: offer.segmentIndex, seconds: offer.seconds } : null;
        rs.version += 1;
        // The cue on approach: the HUD's prompt and a caption, with the portage's known cost.
        if (offer) gameEvents.emit('portage-offer', { segmentIndex: offer.segmentIndex, seconds: offer.seconds });
      }
      inputs.portageReady = offer !== null;
      inputs.portageAccept = controls.jump && !prevJump;
      inputs.portageSeconds = offer?.seconds ?? 0;
      prevJump = controls.jump;

      stepVehicleMode(rs.machine, inputs, result);
      if (result.cueRaised) {
        rs.version += 1;
        gameEvents.emit('raft-capsize-cue', { segmentIndex: ctx.segmentIndex });
      }
      if (result.transition) act(ctx, rs, raft, result.transition);

      const mode = rs.machine.mode;
      setVehicleAboard(mode === 'raft', ctx.run);
      if (mode === 'swimming' || mode === 'reboarding') stepSwim(ctx, rs, raft, dt);
      else if (mode === 'portage') stepCarry(rs, raft);
    },
  };
}
