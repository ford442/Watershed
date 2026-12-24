/**
 * raft.ts — paddling the raft down the river (#577 C.2).
 *
 * The raft does not steer by looking (its camera follows the hull). A / D (`applyRaftSteer`) is a
 * paddle-free push along the hull's right axis with a little yaw; a one-sided paddle stroke turns
 * the nose; and it moves on the current and on strokes — both
 * paddles at once for a straight push, which arms the forward bias that carries the stroke on
 * (`BIAS.DURATION`). Every stroke frame costs stamina and nothing regenerates for 0.4 s after one,
 * so a player paddles in a rhythm, not with the key held: `strokeEvery` frames apart, `strokeFrames`
 * long. The policy reads what the player watches — the hull's heading and spin, where the river
 * goes, the water it sits in — and nothing else:
 *
 *   - aim at the centreline `lookahead` m ahead (the same tracker the runner's pursuit uses);
 *   - heading error, damped by the spin (`yawDamping`), past `deadband` → A / D toward it; past
 *     `strokeTurn` a stroke is one-sided (the far paddle turns the hull toward the aim);
 *   - otherwise strokes are straight pushes, while the raft is under `targetSpeed`;
 *   - that speed is progress toward the aim, and the flow at the hull counts toward it by the same
 *     measure: in a current that already carries the raft downriver a cautious pilot saves its
 *     arms, and in an eddy running back upstream it paddles;
 *   - a telegraphing or active hazard ahead (the HUD's reach plus `margin`): no strokes, brake (S);
 *   - a portage on offer (the HUD's prompt, #624): taken with Jump when `takePortage`;
 *   - in the water after a capsize (#624): swim at the hull (stick toward it, the stroke held),
 *     and once the HUD says it is in reach, hold Jump to climb aboard.
 *
 * `raftCautiousPolicy` / `raftRacerPolicy` / `raftNovicePolicy` are the three the campaign names
 * (`cautious`, `racer`, `novice` on a raft run: pilots/registry.ts).
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { createRng } from '../../../math/random';
import { InputButton } from '../../../input/InputFrame';
import type { LiveHazard } from '../../../systems/hazards/hazardLive';
import { createCentrelineTracker } from './centreline';
import { createPilot, yawToward, type Pilot, type PilotCommand, type PilotPolicy, type PilotView } from './pilot';
import type { HeadlessRun } from '../createHeadlessRun';

export interface RaftPilotOptions {
  /** Metres of centreline ahead to aim at (default 14). */
  lookahead?: number;
  /** Horizontal speed to hold, m/s: straight strokes only while under it (default 4). */
  targetSpeed?: number;
  /** Frames between the starts of two strokes (default 70: about what stamina regenerates). */
  strokeEvery?: number;
  /** Frames a stroke is held (default 1). */
  strokeFrames?: number;
  /** Metres off the aim point (along the hull's right) under which the pilot does not steer (default 0.6). */
  deadband?: number;
  /** Seconds of sideways drift the steer leads by (default 0.6). */
  lateralLead?: number;
  /** Heading error, rad, past which a stroke is one-sided, turning the nose (default 0.5). */
  strokeTurn?: number;
  /** Seconds of spin subtracted from the heading error (default 0.4). */
  yawDamping?: number;
  /** Count the surface current at the hull toward `targetSpeed` (default true). */
  rideCurrent?: boolean;
  /** Hold short of telegraphing / active hazards by this many metres beyond their reach; null ignores them (default 14). */
  margin?: number | null;
  /** Take a portage the HUD offers (default false: run the water). */
  takePortage?: boolean;
}

/** Stick deflection under which an axis toward the hull is left at rest (m). */
const SWIM_AXIS_DEADBAND = 0.3;

/**
 * In the water: swim at the hull and climb aboard once in reach (#624). Returns false aboard. Every
 * pilot swims the same way: a player who has gone over has one thing to do.
 */
export function swimToRaft(view: PilotView, out: PilotCommand): boolean {
  const m = view.raftMode;
  if (!m.inWater) return false;
  out.paddleL = 0;
  out.paddleR = 0;
  out.yaw = 0;
  out.pitch = 0;
  // The follow camera looks downstream (−z): stick-right is +x, stick-up is −z.
  out.moveX = m.toRaftX > SWIM_AXIS_DEADBAND ? 1 : m.toRaftX < -SWIM_AXIS_DEADBAND ? -1 : 0;
  out.moveY = m.toRaftZ < -SWIM_AXIS_DEADBAND ? 1 : m.toRaftZ > SWIM_AXIS_DEADBAND ? -1 : 0;
  out.buttons = InputButton.STROKE;
  if (m.nearRaft || m.mode === 'reboarding') out.buttons |= InputButton.JUMP | InputButton.CLIMB;
  return true;
}

/** Wrap an angle into (−π, π]. */
function wrap(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

/** Inside a telegraphing / active hazard's reach plus `margin`. */
function heldBy(hazards: readonly LiveHazard[], x: number, z: number, margin: number): boolean {
  for (const hazard of hazards) {
    if (hazard.phase === 'armed' || !hazard.anchor) continue;
    if (Math.hypot(x - hazard.anchor[0], z - hazard.anchor[2]) < hazard.radius + margin) return true;
  }
  return false;
}

/** How far ahead (m) a paddler steers clear of a floating log, and how much room it leaves. */
const DEBRIS_LOOK = 10;
const DEBRIS_ROOM = 2.5;

/** Move `target` sideways, clear of the nearest floating object on the way to it. */
function steerClear(view: PilotView, target: { x: number; z: number }): void {
  const dx = target.x - view.x;
  const dz = target.z - view.z;
  const length = Math.hypot(dx, dz);
  if (length < 1e-6) return;
  const fx = dx / length;
  const fz = dz / length;
  let nearest = Math.min(DEBRIS_LOOK, length);
  let across: number | null = null;
  for (const { x, z } of view.afloat) {
    const ahead = (x - view.x) * fx + (z - view.z) * fz;
    const side = (z - view.z) * fx - (x - view.x) * fz;
    if (ahead <= 0 || ahead >= nearest || Math.abs(side) >= DEBRIS_ROOM) continue;
    nearest = ahead;
    across = side;
  }
  if (across === null) return;
  // Past it on the side with less to go.
  const shift = across - (across > 0 ? DEBRIS_ROOM : -DEBRIS_ROOM);
  target.x -= fz * shift;
  target.z += fx * shift;
}

export function raftPolicy(options: RaftPilotOptions = {}): PilotPolicy {
  const lookahead = options.lookahead ?? 14;
  const targetSpeed = options.targetSpeed ?? 4;
  const strokeEvery = Math.max(1, Math.floor(options.strokeEvery ?? 70));
  const strokeFrames = Math.max(1, Math.floor(options.strokeFrames ?? 1));
  const deadband = options.deadband ?? 0.6;
  const strokeTurn = options.strokeTurn ?? 0.5;
  const yawDamping = options.yawDamping ?? 0.4;
  const lateralLead = options.lateralLead ?? 0.6;
  const rideCurrent = options.rideCurrent ?? true;
  const margin = options.margin === undefined ? 14 : options.margin;
  const takePortage = options.takePortage ?? false;
  const tracker = createCentrelineTracker();
  const target = { x: 0, y: 0, z: 0 };
  /** Frames since the last stroke began. */
  let since = strokeEvery;

  return (view, out) => {
    out.moveX = 0;
    out.moveY = 0;
    out.buttons = 0;
    out.yaw = 0;
    out.pitch = 0;
    out.paddleL = 0;
    out.paddleR = 0;
    since += 1;

    if (swimToRaft(view, out)) return;
    // Carried along the bank: nothing to paddle.
    if (view.raftMode.mode !== 'raft') return;
    if (takePortage && view.raftMode.portageSeconds !== null) {
      out.buttons = InputButton.JUMP;
      return;
    }

    const fix = tracker.locate(view);
    if (!fix) return;
    tracker.ahead(fix, lookahead, target);
    steerClear(view, target);
    const aim = yawToward(target.x - view.x, target.z - view.z);
    out.yaw = aim;

    if (margin !== null && heldBy(view.hazards, view.x, view.z, margin)) {
      out.moveY = -1;
      return;
    }


    // A / D: along the hull's right (applyRaftSteer), toward the aim point, led by the drift
    // already under way. Forward is (−sin h, −cos h), so right is (cos h, −sin h).
    const dx = target.x - (view.x + view.vx * lateralLead);
    const dz = target.z - (view.z + view.vz * lateralLead);
    const across = dx * Math.cos(view.heading) - dz * Math.sin(view.heading);
    if (Math.abs(across) > deadband) out.moveX = across > 0 ? 1 : -1;

    // Strokes push along the nose. Positive error: the aim is left of the nose (toward −X facing −Z).
    const error = wrap(aim - view.heading) - view.yawRate * yawDamping;
    // Progress toward the aim, not speed: an eddy that carries the raft back upstream, or a
    // current across the river, is no reason to rest the arms (#624: a racer sat 90 s in one).
    const aimX = -Math.sin(aim);
    const aimZ = -Math.cos(aim);
    const made = view.vx * aimX + view.vz * aimZ;
    const current = rideCurrent && view.flow.wet ? view.flow.speed * (view.flow.dirX * aimX + view.flow.dirZ * aimZ) : 0;
    const wantsPush = Math.max(made, current) < targetSpeed;
    if (since >= strokeEvery && wantsPush) since = 0;
    if (since >= strokeFrames) return;

    if (Math.abs(error) > strokeTurn) {
      // Turn the nose first: the left paddle turns the hull right (applyPaddleForces), and the other way.
      if (error > 0) out.paddleR = 1;
      else out.paddleL = 1;
    } else {
      out.paddleL = 1;
      out.paddleR = 1;
    }
    // A stroke owns the frame: A / D is the paddle-free steer (applyRaftSteering).
    out.moveX = 0;
  };
}

/**
 * The cautious paddler's pace over the defaults: an easy 2 m/s, counting the current (#617 C). A
 * stroke every 70 frames holds about 4 m/s at most; under 3 the cautious paddler strokes on almost
 * every beat and is the racer, stroke for stroke.
 */
export const RAFT_CAUTIOUS_DEFAULTS: Readonly<RaftPilotOptions> = Object.freeze({ targetSpeed: 2, takePortage: true });

/** Paddles when it must: an easy pace, rides the current, holds short of hazards. */
export function raftCautiousPolicy(options: RaftPilotOptions = {}): PilotPolicy {
  return raftPolicy({ ...RAFT_CAUTIOUS_DEFAULTS, ...options });
}

/**
 * Paddles every beat and through the hazards. Its rhythm stays the default 70
 * frames, the fastest stamina sustains (cost 15, 20 / s after a 0.4 s pause): at 45 it ran dry
 * within 8 s and could not even turn the nose off a bank; a higher target or a longer look ahead
 * only crashed it into the banks more (#617 C).
 */
export const RAFT_RACER_DEFAULTS: Readonly<RaftPilotOptions> = Object.freeze({
  targetSpeed: 6,
  margin: null,
});

export function raftRacerPolicy(options: RaftPilotOptions = {}): PilotPolicy {
  return raftPolicy({ ...RAFT_RACER_DEFAULTS, ...options });
}

export interface RaftNoviceOptions extends RaftPilotOptions {
  /** Seed of the novice's noise (default 1). */
  seed?: number;
  /** Frames between seeing and acting (default 15). */
  reactionFrames?: number;
  /** Chance that a stroke is missed (default 0.2). */
  missChance?: number;
  /** Chance per frame that the steer is held the wrong way for `slipFrames` (default 0.003). */
  slipChance?: number;
  slipFrames?: number;
}

/** The cautious paddler through slower, noisier hands: late, a stroke missed, a wrong-way steer. */
export function raftNovicePolicy(options: RaftNoviceOptions = {}): PilotPolicy {
  const rng = createRng(options.seed ?? 1);
  const reaction = Math.max(0, Math.floor(options.reactionFrames ?? 15));
  const missChance = options.missChance ?? 0.2;
  const slipChance = options.slipChance ?? 0.003;
  const slipFrames = Math.max(1, Math.floor(options.slipFrames ?? 20));
  // The novice paddles like the cautious pilot but does not know the river: no portage.
  const decide = raftPolicy({ ...RAFT_CAUTIOUS_DEFAULTS, deadband: 1.2, takePortage: false, ...options });
  const blank = (): PilotCommand => ({ moveX: 0, moveY: 0, buttons: 0, yaw: 0, pitch: 0, paddleL: 0, paddleR: 0 });
  const ring: PilotCommand[] = Array.from({ length: reaction + 1 }, blank);
  let head = 0;
  let filled = 0;
  let slip = 0;
  let missing = false;
  let stroking = false;

  return (view, out) => {
    decide(view, ring[head]);
    head = (head + 1) % ring.length;
    filled = Math.min(filled + 1, ring.length);
    const acted = filled < ring.length ? ring[0] : ring[head];

    // Draws in a fixed order every frame, whatever happens, so the stream stays aligned.
    const missRoll = rng();
    const slipRoll = rng();
    const stroke = (acted.paddleL ?? 0) > 0 || (acted.paddleR ?? 0) > 0;
    if (stroke && !stroking) missing = missRoll < missChance;
    stroking = stroke;
    if (slip > 0) slip -= 1;
    else if (slipRoll < slipChance) slip = slipFrames;

    out.moveX = slip > 0 ? -acted.moveX : acted.moveX;
    out.moveY = acted.moveY;
    out.buttons = acted.buttons;
    out.yaw = acted.yaw;
    out.pitch = acted.pitch;
    out.paddleL = missing ? 0 : acted.paddleL;
    out.paddleR = missing ? 0 : acted.paddleR;
  };
}

/** A raft pilot over `run` (`policy` defaults to the cautious paddler). */
export function raftPilot(run: HeadlessRun, name: string, policy: PilotPolicy = raftCautiousPolicy()): Pilot {
  return createPilot(run, name, policy);
}
