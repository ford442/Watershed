/**
 * kayakSimSystem.ts — the kayak's step, `vehicle-kayak` (#659 B): at the vehicle slot (95, after
 * the world step), on SIM_DT, from `ctx.input` and `ctx.water`, page and headless alike.
 *
 * Each step: the edge follows the stick; the river pushes on the keel points (kayakWater.ts); the
 * paddle puts impulses in at the blade; the balance / roll machine (kayakRoll.ts) decides whether
 * the hull stays up. A missed roll hands the player to the #624 swim flow through
 * `takeOverboard` (the swimmer system, order 96, the same step).
 *
 * It runs on the thread that steps SimCore, not in the Rapier worker: the worker answers a step
 * per round trip, and a kayak run has to replay step for step.
 */
import { PHYSICS } from '../../constants/game';
import type { SimContext, SimSystem } from '../../sim/core/SimCore';
import type { Run } from '../../sim/core/runScope';
import { createPlayerControls, fillPlayerControls, type PlayerControls } from '../../input/playerControls';
import { createInputFrame } from '../../input/InputFrame';
import type { RapierBody, Vec3Like } from '../../physics/rapierTypes';
import {
  getRegisteredBathymetrySource,
  sampleWaterSheetY,
  type BathymetrySource,
} from '../../systems/water/bathymetrySampler';
import { setSweObstacles } from '../../systems/water/sweObstacles';
import { findSegmentFrameAt, getSegmentFrame, getSegmentFrames, type SegmentFrame } from '../../systems/map/segmentFrames';
import { getActiveGameplayProfile } from '../../systems/gameplay/activeGameplayProfile';
import { publishRaftSurvival } from '../../systems/journey/runSession';
import { getLiveAssists } from '../../systems/settings/accessRuntime';
import { gameEvents } from '../../systems/events/GameEvents';
import { takeLessonBail } from '../../systems/lessons/lessonRun';
import { setVehicleEdge } from '../../systems/vehicle/edgeChannel';
import { publishVehicleWaterLevel } from '../../systems/water/vehicleWaterDatum';
import { getVehicleMode } from '../vehicleModeRun';
import { createKeelPoints, keelPointsInto, KAYAK_KEEL } from './kayakHull';
import { layoutKayakBoulders, type KayakBoulder } from './kayakBoulders';
import { createKayakWaterKernel, type KayakHullMotion, type KayakWaterSamplers } from './kayakWater';
import { createKayakUnstick } from './kayakUnstick';
import { boardKayak, capsizeDrive, forceCapsize, stepKayakRoll, type KayakRollInputs } from './kayakRoll';
import { kayakRunState, resetKayakRunState, type KayakRunState } from './kayakState';
import { KAYAK, KAYAK_EDDY, KAYAK_EDGE, KAYAK_PADDLE, KAYAK_ROLL, KAYAK_WATER } from './kayakTuning';

export const KAYAK_SIM_ORDER = 95;
export const KAYAK_SIM_ID = 'vehicle-kayak';

/** The body the kayak steps: a Rapier rigid body with impulses at a point. */
export interface KayakRapierBody extends RapierBody {
  applyImpulseAtPoint(impulse: Vec3Like, point: Vec3Like, wakeUp: boolean): void;
}

export interface KayakSimBinding {
  getBody(): KayakRapierBody | null;
  /** Make a boulder solid in the hull's world; returns its removal. */
  addBoulder(boulder: KayakBoulder): () => void;
  /** The live segment frame (default: segmentFrames.getSegmentFrame). */
  frameOf?(index: number): SegmentFrame | null;
  /** The segment's bathymetry (default: the run's registry). */
  bedOf?(index: number): BathymetrySource | null;
  /** The still-water sheet over (x, z) (default: the bathymetry's). */
  sheetAt?(x: number, z: number): number | null;
}

export interface KayakSimSystem extends SimSystem {
  /** True once, on the step the roll was missed (the swimmer system reads it). */
  takeOverboard(): boolean;
  /** The boulders standing now (the host draws them). */
  boulders(): readonly KayakBoulder[];
  /** Bumps when the boulders change. */
  bouldersVersion(): number;
  dispose(): void;
}

const DEG = Math.PI / 180;
/** Segments around the player's that keep their boulders: one behind, three ahead. */
const BEHIND = 1;
const AHEAD = 3;

export function createKayakSimSystem(binding: KayakSimBinding): KayakSimSystem {
  const frameOf = binding.frameOf ?? getSegmentFrame;
  const bedOf = binding.bedOf ?? ((id: number) => getRegisteredBathymetrySource(id) ?? null);
  const sheetAt = binding.sheetAt ?? ((x: number, z: number) => sampleWaterSheetY(x, z));
  const controls: PlayerControls = createPlayerControls();
  const unstick = createKayakUnstick(frameOf, sheetAt);
  const idleFrame = createInputFrame();
  const keel = createKeelPoints();
  const kernel = createKayakWaterKernel(KAYAK_KEEL.length);
  const motion: KayakHullMotion = {
    x: 0, y: 0, z: 0, slopeX: 0, slopeZ: 0, fx: 0, fz: -1, vx: 0, vz: 0, wy: 0, edge: 0, authoredU: 0, authoredW: -1,
  };
  const rollIn: KayakRollInputs = { dt: 0, drive: 0, knock: 0, snap: false, auto: false };
  const at: Vec3Like = { x: 0, y: 0, z: 0 };
  const impulse: Vec3Like = { x: 0, y: 0, z: 0 };
  let samplers: KayakWaterSamplers | null = null;
  let samplersCtx: SimContext | null = null;

  /** Standing boulders by segment: their solids' removals. */
  const standing = new Map<number, { rocks: KayakBoulder[]; remove: Array<() => void> }>();
  let standingList: KayakBoulder[] = [];
  let version = 0;

  let prevJump = false;
  let overboard = false;
  let cooldown = 0;
  let current = 0;
  /** Where the eddy the hull is in was caught. */
  let eddyX = 0;
  let eddyZ = 0;
  let wasWet = false;
  /** The hull's velocity as this step left it: what the next world step changes is a knock. */
  const after: Vec3Like = { x: 0, y: 0, z: 0 };
  let afterValid = false;

  const dropBoulders = (index: number) => {
    const entry = standing.get(index);
    if (!entry) return;
    for (const remove of entry.remove) remove();
    standing.delete(index);
    setSweObstacles(index, []);
  };

  const rebuildList = () => {
    standingList = [...standing.values()].flatMap((e) => e.rocks);
    version += 1;
  };

  const syncBoulders = (segment: number) => {
    let changed = false;
    for (const index of [...standing.keys()]) {
      if (index < segment - BEHIND || index > segment + AHEAD || !frameOf(index)) {
        dropBoulders(index);
        changed = true;
      }
    }
    for (let index = segment - BEHIND; index <= segment + AHEAD; index += 1) {
      if (standing.has(index)) continue;
      const frame = frameOf(index);
      const bed = frame ? bedOf(index) : null;
      if (!frame || !bed) continue;
      const rocks = layoutKayakBoulders(frame, bed);
      standing.set(index, { rocks, remove: rocks.map((r) => binding.addBoulder(r)) });
      setSweObstacles(index, rocks);
      changed = true;
    }
    if (changed) rebuildList();
  };

  const clearLocal = (run: Run | undefined) => {
    prevJump = false;
    overboard = false;
    cooldown = 0;
    current = 0;
    wasWet = false;
    unstick.reset();
    afterValid = false;
    resetKayakRunState(kayakRunState(run));
    setVehicleEdge(0, run);
  };

  /** A sideways knock since last step: lean, and the hit's sound and shake. */
  const readKnock = (body: KayakRapierBody, rx: number, rz: number): number => {
    if (!afterValid) return 0;
    const v = body.linvel();
    const across = (v.x - after.x) * rx + (v.z - after.z) * rz;
    const size = Math.hypot(v.x - after.x, v.z - after.z);
    if (size > KAYAK_ROLL.IMPACT_MIN) {
      const p = body.translation();
      const intensity = Math.min(1, size / 8);
      gameEvents.emit('vehicle-impact', {
        vehicle: 'kayak',
        material: getActiveGameplayProfile().surface,
        point: { x: p.x, y: p.y, z: p.z },
        intensity,
      });
      gameEvents.emit('vehicle-shake', { vehicle: 'kayak', intensity: intensity * 0.5, duration: 0.2 });
    }
    const over = Math.abs(across) - KAYAK_ROLL.IMPACT_MIN;
    // Pushed right, the hull rolls left.
    return over > 0 ? -Math.sign(across) * over * KAYAK_ROLL.IMPACT_GAIN * DEG : 0;
  };

  const stepRoll = (ks: KayakRunState, dt: number, drive: number, knock: number, segment: number) => {
    rollIn.dt = dt;
    rollIn.drive = drive;
    rollIn.knock = knock;
    rollIn.snap = controls.jump && !prevJump;
    rollIn.auto = getLiveAssists().autoJump;
    const event = stepKayakRoll(ks.roll, rollIn);
    if (event === null) return;
    ks.version += 1;
    switch (event) {
      case 'cue':
        gameEvents.emit('raft-capsize-cue', { segmentIndex: segment });
        break;
      case 'capsize':
        gameEvents.emit('raft-tip', undefined);
        break;
      case 'window':
        gameEvents.emit('kayak-roll', { phase: 'window' });
        break;
      case 'rolled':
        ks.rolls += 1;
        gameEvents.emit('kayak-roll', { phase: 'rolled' });
        break;
      case 'overboard':
        ks.missedRolls += 1;
        overboard = true;
        gameEvents.emit('kayak-roll', { phase: 'missed' });
        break;
    }
  };

  const paddle = (ks: KayakRunState, body: KayakRapierBody, wet: number, dt: number) => {
    cooldown = Math.max(0, cooldown - dt);
    ks.strokeAge += dt;
    const { paddleLeft, paddleRight, forward, backward } = controls;
    if (cooldown > 0 || !(paddleLeft || paddleRight || forward || backward)) return;
    const one = paddleLeft !== paddleRight;
    const side: -1 | 1 = one ? (paddleLeft ? -1 : 1) : ks.strokeSide === -1 ? 1 : -1;
    const pull = one ? (side === -1 ? controls.paddleLeftAxis : controls.paddleRightAxis) : 1;
    const reverse = backward && !forward;
    const dir = reverse ? -1 : 1;
    const through = ((motion.vx - waterU) * motion.fx + (motion.vz - waterW) * motion.fz) * dir;
    const fade = Math.max(0, Math.min(1, 1 - through / KAYAK_PADDLE.MAX_SPEED));
    const power = Math.max(0.35, Math.min(1, pull)) * (reverse ? KAYAK_PADDLE.REVERSE_SCALE : 1);
    const bite = wet > 0 ? 1 : KAYAK_PADDLE.DRY_SCALE;
    const dv = KAYAK_PADDLE.STROKE_DV * power * fade * dir * bite;
    const reach = one ? KAYAK_PADDLE.BLADE_X : KAYAK_PADDLE.TANDEM_BLADE_X;
    const rx = -motion.fz;
    const rz = motion.fx;
    at.x = motion.x + rx * side * reach - motion.fx * KAYAK_PADDLE.BLADE_Z;
    at.y = motion.y;
    at.z = motion.z + rz * side * reach - motion.fz * KAYAK_PADDLE.BLADE_Z;
    impulse.x = motion.fx * dv * KAYAK.MASS;
    impulse.y = 0;
    impulse.z = motion.fz * dv * KAYAK.MASS;
    body.applyImpulseAtPoint(impulse, at, true);
    if (one) {
      const inertia = (KAYAK.MASS / 3) * (KAYAK.HALF_WIDTH ** 2 + KAYAK.HALF_LENGTH ** 2);
      body.applyTorqueImpulse({ x: 0, y: side * dir * KAYAK_PADDLE.SWEEP * power * bite * inertia, z: 0 }, true);
    }
    cooldown = KAYAK_PADDLE.PERIOD;
    ks.strokes += 1;
    ks.strokeSide = side;
    ks.strokeAge = 0;
    ks.strokeReverse = reverse;
    gameEvents.emit('kayak-stroke', { side: side === -1 ? 'left' : 'right', power, reverse, point: { x: at.x, y: at.y, z: at.z } });
  };
  /** The mean water under the hull this step (the paddle's fade reads it). */
  let waterU = 0;
  let waterW = 0;

  const readEddy = (ks: KayakRunState, x: number, z: number, waterSpeed: number, groundSpeed: number, dt: number) => {
    const e = KAYAK_EDDY;
    if (!ks.inEddy) {
      if (current > e.MIN_CURRENT && waterSpeed < current * e.SLACK_SHARE && groundSpeed < e.CATCH_SPEED) {
        ks.inEddy = true;
        eddyX = x;
        eddyZ = z;
        ks.catches += 1;
        ks.version += 1;
        gameEvents.emit('kayak-eddy', { phase: 'catch', speed: groundSpeed });
        return;
      }
      // The fastest water lately: it rises at once and is forgotten slowly, so a hull still
      // gliding into the slack remembers the current it came from.
      current = Math.max(waterSpeed, current - (current * dt) / e.MEMORY_SEC);
    } else if (groundSpeed > e.PEEL_SPEED && waterSpeed > current * e.SLACK_SHARE) {
      // Out of the slack and moving: speed gathered inside the eddy is not yet a peel-out.
      ks.inEddy = false;
      ks.version += 1;
      ks.peels += 1;
      gameEvents.emit('kayak-eddy', { phase: 'peel', speed: groundSpeed });
    } else if (Math.hypot(x - eddyX, z - eddyZ) > e.LEAVE) {
      // An eddy is a place: paddled out of it into still water, it is left with no peel-out.
      ks.inEddy = false;
      ks.version += 1;
      current = 0;
    }
  };

  /** The still sheet's gradient under (x, z), over a metre each way (0 off the river). */
  const readSlope = (x: number, z: number) => {
    const here = sheetAt(x, z);
    const max = KAYAK_WATER.MAX_SLOPE;
    const rise = (dx: number, dz: number) => {
      if (here === null) return 0;
      const ahead = sheetAt(x + dx, z + dz);
      const behind = sheetAt(x - dx, z - dz);
      const span = (ahead === null ? 0 : 1) + (behind === null ? 0 : 1);
      return span === 0 ? 0 : Math.max(-max, Math.min(max, ((ahead ?? here) - (behind ?? here)) / span));
    };
    motion.slopeX = rise(1, 0);
    motion.slopeZ = rise(0, 1);
  };

  return {
    id: KAYAK_SIM_ID,
    order: KAYAK_SIM_ORDER,
    takeOverboard() {
      const out = overboard;
      overboard = false;
      return out;
    },
    boulders: () => standingList,
    bouldersVersion: () => version,
    dispose() {
      for (const index of [...standing.keys()]) dropBoulders(index);
      standingList = [];
      version += 1;
    },
    reset(ctx) {
      for (const index of [...standing.keys()]) dropBoulders(index);
      rebuildList();
      clearLocal(ctx.run);
    },
    step(ctx, dt) {
      const body = binding.getBody();
      if (!body) return;
      const game = ctx.game.state();
      if (game.isPaused) return;
      const ks = kayakRunState(ctx.run);
      const aboard = getVehicleMode(ctx.run) === 'raft';
      // Climbed back in, carried past, or respawned: upright again.
      if (aboard && !overboard && ks.roll.phase === 'overboard') {
        boardKayak(ks.roll);
        ks.version += 1;
      }
      // A lesson's "flip it on purpose": taken whatever the boat is doing, so none lingers.
      if (takeLessonBail(ctx.run) && aboard && forceCapsize(ks.roll)) {
        ks.version += 1;
        gameEvents.emit('raft-tip', undefined);
      }
      fillPlayerControls(aboard && !game.isWipeout ? ctx.input : idleFrame, false, controls);
      syncBoulders(ctx.segmentIndex);

      const p = body.translation();
      const q = body.rotation();
      const v = body.linvel();
      let fx = -2 * (q.x * q.z + q.w * q.y);
      let fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
      const len = Math.hypot(fx, fz) || 1;
      fx /= len;
      fz /= len;

      const upright = aboard && ks.roll.phase === 'upright';
      const target = upright ? Math.max(-1, Math.min(1, ctx.input.moveX)) * KAYAK_EDGE.MAX_DEG * DEG : 0;
      ks.edge += (target - ks.edge) * Math.min(1, KAYAK_EDGE.RATE * dt);
      const edge01 = ks.edge / (KAYAK_EDGE.MAX_DEG * DEG);

      motion.x = p.x;
      motion.y = p.y;
      motion.z = p.z;
      readSlope(p.x, p.z);
      motion.fx = fx;
      motion.fz = fz;
      motion.vx = v.x;
      motion.vz = v.z;
      motion.wy = body.angvel().y;
      motion.edge = edge01;
      // Where the solver has no field (Low quality): the segment's current, straight downstream.
      const frame = frameOf(ctx.segmentIndex);
      const flow = getActiveGameplayProfile().flowCap * KAYAK_WATER.CURRENT_GAIN;
      const head = frame?.samples[0];
      const tail = frame?.samples[frame.samples.length - 1];
      const dx = head && tail ? tail[0] - head[0] : 0;
      const dz = head && tail ? tail[2] - head[2] : -1;
      const d = Math.hypot(dx, dz) || 1;
      motion.authoredU = (dx / d) * flow;
      motion.authoredW = (dz / d) * flow;

      if (samplersCtx !== ctx) {
        samplersCtx = ctx;
        samplers = {
          flowAt: (x, z, out) => ctx.water.flowAt(x, z, out),
          stageAt: (x, z) => ctx.water.stageAt(x, z),
          sheetAt,
        };
      }

      const knock = readKnock(body, -fz, fx);
      const water = kernel.step(motion, keelPointsInto(edge01, keel), samplers!, dt);
      waterU = water.waterU;
      waterW = water.waterW;
      // The out-of-bounds check's depth is measured under the water the hull is on (#624 A).
      const sheet = sheetAt(p.x, p.z);
      publishVehicleWaterLevel(sheet === null ? null : sheet + (ctx.water.stageAt(p.x, p.z) ?? 0));

      for (const k of water.impulses) {
        if (k.dvx === 0 && k.dvz === 0) continue;
        impulse.x = k.dvx * KAYAK.MASS;
        impulse.y = 0;
        impulse.z = k.dvz * KAYAK.MASS;
        at.x = k.x;
        at.y = p.y;
        at.z = k.z;
        body.applyImpulseAtPoint(impulse, at, true);
      }

      const wet = water.wet > 0;
      const vy = body.linvel().y;
      if (wet) {
        if (!wasWet && vy < -KAYAK_WATER.SLAP_SPEED) {
          gameEvents.emit('kayak-slap', { intensity: Math.min(1, -vy / 9) });
        }
        impulse.x = 0;
        impulse.z = 0;
        // Damp the bob, not the descent: riding a sloped surface is a vertical speed of its own.
        const ride = motion.slopeX * motion.vx + motion.slopeZ * motion.vz;
        impulse.y = (water.lift * dt - (vy - ride) * Math.min(1, KAYAK_WATER.HEAVE_DAMPING * water.wet * dt)) * KAYAK.MASS;
        // Downhill, as far as the water is running: the slack behind a rock holds still.
        const running = Math.min(1, water.waterSpeed / KAYAK_WATER.SLOPE_CURRENT);
        const steep = 1 + motion.slopeX * motion.slopeX + motion.slopeZ * motion.slopeZ;
        const pull = (Math.abs(PHYSICS.GRAVITY) * KAYAK_WATER.SLOPE_GAIN * water.wet * running * dt * KAYAK.MASS) / steep;
        impulse.x = -motion.slopeX * pull;
        impulse.z = -motion.slopeZ * pull;
        body.applyImpulse(impulse, true);
      }
      wasWet = wet;

      // The carve: an edged hull moving forward turns toward the edged side.
      const forwardSpeed = (motion.vx - waterU) * fx + (motion.vz - waterW) * fz;
      if (upright && wet && forwardSpeed > 0) {
        const inertia = (KAYAK.MASS / 3) * (KAYAK.HALF_WIDTH ** 2 + KAYAK.HALF_LENGTH ** 2);
        body.applyTorqueImpulse({ x: 0, y: -ks.edge * KAYAK_EDGE.CARVE * Math.min(KAYAK_EDGE.CARVE_SPEED, forwardSpeed) * inertia * dt, z: 0 }, true);
      }

      if (aboard && !game.isWipeout) {
        const drive = wet && ks.roll.phase === 'upright' ? capsizeDrive(water.across, water.shear, edge01) : 0;
        stepRoll(ks, dt, drive, knock, ctx.segmentIndex);
        if (ks.roll.phase === 'upright') {
          paddle(ks, body, water.wet, dt);
          // The segment under the hull: the treadmill's index stays put through a map's lead-in,
          // and a carry aimed off it would put the hull back upstream.
          const under = findSegmentFrameAt(getSegmentFrames(), body.translation())?.index ?? ctx.segmentIndex;
          const paddling = controls.forward || controls.backward || controls.paddleLeft || controls.paddleRight;
          if (unstick.step({ body, segment: under, paddling, wet: water.wet, inEddy: ks.inEddy, fx: motion.fx, fz: motion.fz, dt })) {
            afterValid = false;
          }
        } else {
          ks.strokeAge += dt;
        }
        publishRaftSurvival(wet);
      }
      prevJump = controls.jump;
      if (aboard) readEddy(ks, motion.x, motion.z, water.waterSpeed, Math.hypot(motion.vx, motion.vz), dt);

      setVehicleEdge(ks.edge + ks.roll.lean, ctx.run);
      const end = body.linvel();
      const ground = Math.hypot(end.x, end.z);
      if (ground > KAYAK.SPEED_CAP) {
        const scale = KAYAK.SPEED_CAP / ground;
        body.setLinvel({ x: end.x * scale, y: end.y, z: end.z * scale }, true);
      }
      after.x = end.x;
      after.y = end.y;
      after.z = end.z;
      afterValid = true;
    },
  };
}
