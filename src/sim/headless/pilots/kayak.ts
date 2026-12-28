/**
 * kayak.ts — paddling the kayak down the river (#659 C.1).
 *
 * The kayak turns by its blades and its edge (its camera follows the hull), and the current moves
 * it sideways as much as the paddler does. The policy reads what a player watches — the hull's
 * heading and spin, the river ahead, the water under it, the rocks and logs in sight, the roll
 * prompt — and nothing else:
 *
 *   - aim at the centreline `lookahead` m ahead, round any rock or log on the way;
 *   - ferry: a current across the line is met by pointing the bow into it;
 *   - off the heading: edge toward the turn, and past `strokeTurn` stroke on one side only;
 *   - otherwise paddle while under `targetSpeed`, and back-paddle well over it;
 *   - eddy-hop (`eddies`): slip past a rock, tuck in behind it, sit a moment, then peel out hard;
 *   - wedged: back off, then turn away;
 *   - going round in a whirlpool: never mind the heading, both blades hard until clear of it;
 *   - gone over: wait for the roll window and snap; in the water, swim and climb aboard (raft.ts).
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { createRng } from '../../../math/random';
import { InputButton } from '../../../input/InputFrame';
import type { LiveHazard } from '../../../systems/hazards/hazardLive';
import { createCentrelineTracker } from './centreline';
import { yawToward, type PilotCommand, type PilotPolicy, type PilotView } from './pilot';
import { swimToRaft } from './raft';

export interface KayakPilotOptions {
  /** Metres of centreline ahead to aim at (default 11). */
  lookahead?: number;
  /** Speed toward the aim to hold, m/s: paddle while under it (default 6). */
  targetSpeed?: number;
  /** Back-paddle once this far over `targetSpeed`, m/s; null lets the river run it (default 1). */
  checkAt?: number | null;
  /** Heading error, rad, past which the pilot edges (default 0.15). */
  edgeTurn?: number;
  /** Heading error, rad, past which strokes are one-sided (default 0.4). */
  strokeTurn?: number;
  /** Seconds of spin subtracted from the heading error (default 0.3). */
  yawDamping?: number;
  /** Hold short of hazards by this many metres beyond their reach; null ignores them (default 14). */
  margin?: number | null;
  takePortage?: boolean;
  /** Tuck in behind rocks on the way (default false). */
  eddies?: boolean;
}

/** The paddler's own speed through the water, m/s, for the ferry angle. */
const PADDLE_SPEED = 4;
/** How much faster the hull is carried than the surface field reads (what a player learns). */
const CARRY = 2.5;
const LOOK = 12;
const ROOM = 1.2;
/** Wedged: less than this far (m) from where it was this many frames ago. */
const STUCK_DISTANCE = 1.5;
const STUCK_FRAMES = 120;
const BACK_FRAMES = 60;
/** Carried round: this many frames faster than `ROUND_SPEED` m/s without getting this far (m) from where they began. */
const ROUND_DISTANCE = 25;
const ROUND_SPEED = 5;
const ROUND_FRAMES = 480;
const EDDY_BEHIND = 1.5;
const EDDY_TIMEOUT = 240;
const EDDY_HOLD = 40;

function wrap(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

function heldBy(hazards: readonly LiveHazard[], x: number, z: number, margin: number): boolean {
  for (const hazard of hazards) {
    if (hazard.phase === 'armed' || !hazard.anchor) continue;
    if (Math.hypot(x - hazard.anchor[0], z - hazard.anchor[2]) < hazard.radius + margin) return true;
  }
  return false;
}

/** Move `target` sideways, clear of the nearest rock or log between the hull and it. */
function steerClear(view: PilotView, target: { x: number; z: number }): void {
  const dx = target.x - view.x;
  const dz = target.z - view.z;
  const length = Math.hypot(dx, dz);
  if (length < 1e-6) return;
  const fx = dx / length;
  const fz = dz / length;
  let nearest = Math.min(LOOK, length + 2);
  let shift = 0;
  const consider = (x: number, z: number, radius: number) => {
    const ahead = (x - view.x) * fx + (z - view.z) * fz;
    const side = (z - view.z) * fx - (x - view.x) * fz;
    const room = radius + ROOM;
    if (ahead <= 0 || ahead >= nearest || Math.abs(side) >= room) return;
    nearest = ahead;
    shift = side - (side > 0 ? room : -room);
  };
  for (const r of view.rocks) consider(r.x, r.z, r.radius);
  for (const d of view.afloat) consider(d.x, d.z, 1);
  target.x -= fz * shift;
  target.z += fx * shift;
}

type Hop = 'cruise' | 'approach' | 'hold';

/** The eddy hop's memory: which rock, and how far into it. */
function createHop() {
  let state: Hop = 'cruise';
  let rockX = 0;
  let rockZ = 0;
  let radius = 0;
  let dirX = 0;
  let dirZ = -1;
  let time = 0;
  let lastKey = '';

  return {
    /** Sets `target` and returns what the paddler does about the current rock. */
    step(view: PilotView, target: { x: number; z: number }, downX: number, downZ: number): Hop {
      if (state === 'cruise') {
        for (const r of view.rocks) {
          const ahead = (r.x - view.x) * downX + (r.z - view.z) * downZ;
          const key = `${r.x}:${r.z}`;
          if (key === lastKey || ahead < 4 || ahead > 14) continue;
          lastKey = key;
          state = 'approach';
          rockX = r.x;
          rockZ = r.z;
          radius = r.radius;
          dirX = downX;
          dirZ = downZ;
          time = 0;
          break;
        }
        return 'cruise';
      }
      time += 1;
      const along = (view.x - rockX) * dirX + (view.z - rockZ) * dirZ;
      if (state === 'approach') {
        if (time > EDDY_TIMEOUT || along > radius + 6) {
          state = 'cruise';
          return 'cruise';
        }
        const side = (view.z - rockZ) * dirX - (view.x - rockX) * dirZ >= 0 ? 1 : -1;
        const behind = radius + EDDY_BEHIND;
        if (along < radius * 0.5) {
          // Past it on the hull's own side first.
          target.x = rockX - dirZ * side * behind + dirX * radius;
          target.z = rockZ + dirX * side * behind + dirZ * radius;
        } else {
          target.x = rockX + dirX * behind;
          target.z = rockZ + dirZ * behind;
          if (Math.hypot(view.x - target.x, view.z - target.z) < 1.3) {
            state = 'hold';
            time = 0;
          }
        }
        return 'approach';
      }
      if (time > EDDY_HOLD) state = 'cruise';
      return 'hold';
    },
    reset() {
      state = 'cruise';
    },
  };
}

export function kayakPolicy(options: KayakPilotOptions = {}): PilotPolicy {
  const lookahead = options.lookahead ?? 11;
  const targetSpeed = options.targetSpeed ?? 6;
  const edgeTurn = options.edgeTurn ?? 0.15;
  const strokeTurn = options.strokeTurn ?? 0.4;
  const yawDamping = options.yawDamping ?? 0.3;
  const margin = options.margin === undefined ? 14 : options.margin;
  const takePortage = options.takePortage ?? false;
  const eddies = options.eddies ?? false;
  const checkAt = options.checkAt === undefined ? 1 : options.checkAt;
  const tracker = createCentrelineTracker();
  const hop = createHop();
  const target = { x: 0, y: 0, z: 0 };
  const beyond = { x: 0, y: 0, z: 0 };
  let stuck = 0;
  let backing = 0;
  let markX = 0;
  let markZ = 0;
  let round = 0;
  let roundX = 0;
  let roundZ = 0;

  return (view, out) => {
    out.moveX = 0;
    out.moveY = 0;
    out.buttons = 0;
    out.yaw = 0;
    out.pitch = 0;
    out.paddleL = 0;
    out.paddleR = 0;

    if (swimToRaft(view, out)) {
      hop.reset();
      stuck = 0;
      return;
    }
    // Upside down: nothing to do but wait for the window, then snap.
    if (view.raftMode.rollWindow) {
      out.buttons = InputButton.JUMP;
      return;
    }
    if (view.raftMode.upsideDown || view.raftMode.mode !== 'raft') return;
    if (takePortage && view.raftMode.portageSeconds !== null) {
      out.buttons = InputButton.JUMP;
      return;
    }

    const fix = tracker.locate(view);
    if (!fix) return;
    tracker.ahead(fix, lookahead, target);
    tracker.ahead(fix, lookahead + 3, beyond);
    const lineX = beyond.x - view.x;
    const lineZ = beyond.z - view.z;
    const lineLength = Math.hypot(lineX, lineZ) || 1;
    if (Math.hypot(view.x - roundX, view.z - roundZ) > ROUND_DISTANCE) {
      roundX = view.x;
      roundZ = view.z;
      round = 0;
    } else if (view.speed > ROUND_SPEED) {
      round += 1;
    }
    if (round > ROUND_FRAMES) {
      // The spin turns the nose faster than steering does; way on is what breaks out of it.
      out.moveY = 1;
      hop.reset();
      return;
    }
    const doing = eddies ? hop.step(view, target, lineX / lineLength, lineZ / lineLength) : 'cruise';
    if (doing === 'cruise') steerClear(view, target);
    const aim = yawToward(target.x - view.x, target.z - view.z);
    out.yaw = aim;

    if (margin !== null && heldBy(view.hazards, view.x, view.z, margin)) {
      out.moveY = -1;
      return;
    }
    const made = view.vx * -Math.sin(aim) + view.vz * -Math.cos(aim);
    if (doing === 'hold') {
      // Sit in the slack: check any way still on.
      if (view.speed > 1) out.moveY = -1;
      stuck = 0;
      return;
    }

    if (backing > 0) {
      backing -= 1;
      out.moveY = -1;
      return;
    }
    if (Math.hypot(view.x - markX, view.z - markZ) > STUCK_DISTANCE) {
      markX = view.x;
      markZ = view.z;
      stuck = 0;
    } else if (++stuck > STUCK_FRAMES) {
      stuck = 0;
      backing = BACK_FRAMES;
      return;
    }

    // Ferry: the current across the line (right of the aim is positive) is met bow-first.
    const carried = view.flow.wet ? view.flow.speed * CARRY : 0;
    const cross = carried * (view.flow.dirX * Math.cos(aim) - view.flow.dirZ * Math.sin(aim));
    const ferry = Math.asin(Math.max(-0.7, Math.min(0.7, cross / PADDLE_SPEED)));
    const error = wrap(aim + ferry - view.heading) - view.yawRate * yawDamping;

    // Positive error: the aim is left of the nose. A left edge carves left; a right blade turns left.
    if (Math.abs(error) > edgeTurn) out.moveX = error > 0 ? -1 : 1;
    if (Math.abs(error) > strokeTurn) {
      if (error > 0) out.paddleR = 1;
      else out.paddleL = 1;
    } else if (made < targetSpeed) {
      out.moveY = 1;
    } else if (checkAt !== null && made > targetSpeed + checkAt) {
      // The slope carries a hull well past a paddler's pace: check it, as a careful one does.
      out.moveY = -1;
    }
  };
}

/** Catches the eddies on the way, ferries, holds for hazards, carries round what it can. */
export function kayakCautiousPolicy(options: KayakPilotOptions = {}): PilotPolicy {
  return kayakPolicy({ targetSpeed: 3, checkAt: 1, eddies: true, takePortage: true, ...options });
}

/** The fast line: no stopping, rocks passed, not used. */
export function kayakRacerPolicy(options: KayakPilotOptions = {}): PilotPolicy {
  return kayakPolicy({ targetSpeed: 9, checkAt: null, lookahead: 13, margin: null, ...options });
}

export interface KayakNoviceOptions extends KayakPilotOptions {
  seed?: number;
  /** Frames between seeing and acting (default 14). */
  reactionFrames?: number;
  /** Chance per frame that the edge is held the wrong way for `slipFrames` (default 0.003). */
  slipChance?: number;
  slipFrames?: number;
}

/** A learner: late, now and then leaning the wrong way, and no eddies. */
export function kayakNovicePolicy(options: KayakNoviceOptions = {}): PilotPolicy {
  const rng = createRng(options.seed ?? 1);
  const reaction = Math.max(0, Math.floor(options.reactionFrames ?? 14));
  const slipChance = options.slipChance ?? 0.003;
  const slipFrames = Math.max(1, Math.floor(options.slipFrames ?? 20));
  const decide = kayakPolicy({ targetSpeed: 4, ...options });
  const blank = (): PilotCommand => ({ moveX: 0, moveY: 0, buttons: 0, yaw: 0, pitch: 0, paddleL: 0, paddleR: 0 });
  const ring: PilotCommand[] = Array.from({ length: reaction + 1 }, blank);
  let head = 0;
  let filled = 0;
  let slip = 0;

  return (view, out) => {
    decide(view, ring[head]!);
    head = (head + 1) % ring.length;
    filled = Math.min(filled + 1, ring.length);
    const acted = filled < ring.length ? ring[0]! : ring[head]!;
    const slipRoll = rng();
    if (slip > 0) slip -= 1;
    else if (slipRoll < slipChance) slip = slipFrames;

    out.moveX = slip > 0 ? -acted.moveX : acted.moveX;
    out.moveY = acted.moveY;
    out.buttons = acted.buttons;
    out.yaw = acted.yaw;
    out.pitch = acted.pitch;
    out.paddleL = acted.paddleL;
    out.paddleR = acted.paddleR;
    // The roll prompt is on screen now, not a quarter second ago; a learner is slow to it, though.
    if (!view.raftMode.rollWindow && !view.raftMode.inWater) out.buttons &= ~InputButton.JUMP;
  };
}
