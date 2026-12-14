/**
 * centreline.ts — pure pursuit on the river's centreline (#556 C).
 *
 * The runner steers by looking (see pilot.ts), so the pilot is a yaw controller: find where the
 * body is along the live segments' sampled centrelines, take a point `lookahead` metres further
 * down the same polyline, face it, hold forward. Sprint (the RB button) is a latch on the
 * stamina bar: on above `sprintOn`, off below `sprintOff` (the runner's own exhaustion lock
 * re-arms at 0.2), and only while the runner is under `targetSpeed`.
 *
 * The polyline is every live frame's `FRAME_SAMPLES + 1` samples keyed by `frame.index * 32 + j`
 * (the last sample of a segment and the first of the next are the same key), so a progress mark
 * survives the treadmill recycling segments, and the search for the nearest point only looks a
 * few samples around the last one (a meander's loops can bring two stretches close in x/z).
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { InputButton } from '../../../input/InputFrame';
import { FRAME_SAMPLES, type SegmentFrame } from '../../../systems/map/segmentFrames';
import { createPilot, yawToward, type Pilot, type PilotCommand, type PilotPolicy, type PilotView } from './pilot';
import type { HeadlessRun } from '../createHeadlessRun';

export interface CentrelineOptions {
  /** Metres of centreline ahead of the body to aim at (default 9). */
  lookahead?: number;
  /** Horizontal speed to hold, m/s: sprint only while under it (default 26). */
  targetSpeed?: number;
  /** Stamina above which sprint may start (default 0.5). */
  sprintOn?: number;
  /** Stamina below which a sprint is released (default 0.08). */
  sprintOff?: number;
  /**
   * Metres above the centreline at which the pilot is "in the air" (default 4). The runner falls
   * at terminal velocity (~8 m/s) while the river's floor drops faster than that on a steep
   * stretch: at run speed it overshoots the stretch and, at the next segment, the vertical
   * envelope (`yMax`), or drifts off a bend and falls past the hull.
   */
  dropAbove?: number;
  /** Horizontal speed to hold in the air, m/s: no forward push above it, no sprint (default 8). */
  airSpeed?: number;
  /** Aim point distance in the air, m (default 8). */
  airLookahead?: number;
  /**
   * Carry `fastAirSpeed` instead of `airSpeed` while the centreline ahead drops no steeper than
   * `fastAirSlope` (m down per m along, over the next `fastAirProbe` m). Off unless set: a drop
   * steeper than the runner can fall is where carried speed overshoots the line.
   */
  fastAirSpeed?: number;
  /** Slope (drop / run) under which the air is "gentle" (default 0.25). */
  fastAirSlope?: number;
  /** How far ahead the slope is read, m (default 24). */
  fastAirProbe?: number;
  /** Frames at under `stuckSpeed` before the pilot taps JUMP (default 45). */
  stuckFrames?: number;
  /** Horizontal speed under which a forward-pushing pilot counts as stuck, m/s (default 1.5). */
  stuckSpeed?: number;
  /**
   * Jump an authored gap (an `openFloor` lip, a launch shelf: `SegmentFrame.gapT`, the marker the
   * auto-jump assist reads) this many metres before its take-off point, measured along the
   * centreline. Off by default (the plain pilot only jumps when wedged); the racer jumps late.
   */
  gapJumpLead?: number;
  /** Frames JUMP is held for a gap (default 6). */
  gapJumpHold?: number;
  /**
   * The inside line (#617 C): aim up to this many metres off the centreline toward the inside of
   * the bend ahead, in proportion to how hard it turns (full at `insideTurn` radians between the
   * line here and the line at the aim point). Off by default; the racer cuts its corners.
   */
  insideLine?: number;
  /** Turn, rad, at which the full `insideLine` offset applies (default 0.6). */
  insideTurn?: number;
  /**
   * Tap JUMP on the ground every this many frames — the surge a jump press fires once off its
   * cooldown (vehicle tuner: `boostCooldown`, `boostStrength`). Off by default; the racer uses it.
   */
  boostEvery?: number;
  /**
   * Boost and cut the inside line only where the line ahead drops no steeper than this (drop / run
   * over `fastAirProbe` m; default: anywhere) — a steep stretch is a flume intake or a chute, where
   * a surge or a line off the centre goes over the side.
   */
  boostSlope?: number;
}

interface Point {
  key: number;
  x: number;
  y: number;
  z: number;
}

/** Everything the policy keeps between frames. */
interface ChainState {
  points: Point[];
  /** `frames` the chain was built from (the treadmill republishes a new array per pool change). */
  source: ReadonlyArray<SegmentFrame> | null;
  /** Index into `points` of the last nearest segment start. */
  cursor: number;
  sprinting: boolean;
  /** Consecutive frames spent pushing forward under `stuckSpeed`. */
  stuck: number;
  /** Authored gaps on the live frames, as polyline keys (`index * FRAME_SAMPLES + gapT * FRAME_SAMPLES`). */
  gaps: number[];
  /** Gaps already jumped (by key). */
  jumped: Set<number>;
  /** Frames of JUMP still to hold for the current gap. */
  gapHold: number;
}

/** Search radius, in polyline points, around the cursor before falling back to the whole chain. */
const SEARCH_BEHIND = 3;
const SEARCH_AHEAD = 10;
/** A nearest point farther than this (m, horizontal) is not trusted: search the whole chain. */
const LOST_DISTANCE = 60;

function rebuild(state: ChainState, frames: ReadonlyArray<SegmentFrame>): void {
  const byKey = new Map<number, Point>();
  for (const frame of frames) {
    for (let j = 0; j < frame.samples.length; j += 1) {
      const s = frame.samples[j];
      const key = frame.index * FRAME_SAMPLES + j;
      // The shared joint (j = 32 of one segment, j = 0 of the next) keeps the later segment's sample.
      byKey.set(key, { key, x: s[0], y: s[1], z: s[2] });
    }
  }
  state.gaps = [];
  for (const frame of frames) {
    if (frame.gapT !== undefined) state.gaps.push((frame.index + frame.gapT) * FRAME_SAMPLES);
  }
  const prevKey = state.points[state.cursor]?.key;
  state.points = [...byKey.values()].sort((a, b) => a.key - b.key);
  state.source = frames;
  if (prevKey === undefined) {
    state.cursor = 0;
    return;
  }
  const at = state.points.findIndex((p) => p.key >= prevKey);
  state.cursor = at < 0 ? state.points.length - 1 : at;
}

/** Nearest polyline segment (horizontal) within [lo, hi]: returns its start index, `t` along it, and the squared distance. */
function nearest(points: Point[], lo: number, hi: number, x: number, z: number): { i: number; t: number; d2: number } {
  let best = { i: lo, t: 0, d2: Infinity };
  const last = Math.min(hi, points.length - 2);
  for (let i = Math.max(0, lo); i <= last; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const len2 = abx * abx + abz * abz;
    const t = len2 > 1e-9 ? Math.min(1, Math.max(0, ((x - a.x) * abx + (z - a.z) * abz) / len2)) : 0;
    const dx = a.x + abx * t - x;
    const dz = a.z + abz * t - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < best.d2) best = { i, t, d2 };
  }
  return best;
}

/** The point `distance` metres (horizontal arclength) down the polyline from segment `i`, fraction `t`. */
function walk(points: Point[], i: number, t: number, distance: number, out: { x: number; y: number; z: number }): void {
  let seg = i;
  const a0 = points[seg];
  const b0 = points[seg + 1];
  let x = a0.x + (b0.x - a0.x) * t;
  let y = a0.y + (b0.y - a0.y) * t;
  let z = a0.z + (b0.z - a0.z) * t;
  let left = distance;
  while (seg + 1 < points.length) {
    const b = points[seg + 1];
    const len = Math.hypot(b.x - x, b.z - z);
    if (len >= left) {
      const k = len > 1e-9 ? left / len : 0;
      out.x = x + (b.x - x) * k;
      out.y = y + (b.y - y) * k;
      out.z = z + (b.z - z) * k;
      return;
    }
    left -= len;
    x = b.x;
    y = b.y;
    z = b.z;
    seg += 1;
  }
  out.x = x;
  out.y = y;
  out.z = z;
}

/**
 * Horizontal arclength from segment `i`, fraction `t`, to the polyline key `key`; Infinity when the
 * key is behind or beyond `limit` metres.
 */
function distanceToKey(points: Point[], i: number, t: number, key: number, limit: number): number {
  const a = points[i];
  const b = points[i + 1];
  const here = a.key + (b.key - a.key) * t;
  if (key < here) return Infinity;
  let x = a.x + (b.x - a.x) * t;
  let z = a.z + (b.z - a.z) * t;
  let travelled = 0;
  for (let seg = i; seg + 1 < points.length; seg += 1) {
    const next = points[seg + 1];
    const len = Math.hypot(next.x - x, next.z - z);
    if (next.key >= key) {
      const span = next.key - Math.max(points[seg].key, here);
      const k = span > 1e-9 ? (key - Math.max(points[seg].key, here)) / span : 0;
      return travelled + len * k;
    }
    travelled += len;
    if (travelled > limit) return Infinity;
    x = next.x;
    z = next.z;
  }
  return Infinity;
}

/** The centreline pursuit as a policy (stateful: one per pilot). */
export function centrelinePolicy(options: CentrelineOptions = {}): PilotPolicy {
  const lookahead = options.lookahead ?? 9;
  const targetSpeed = options.targetSpeed ?? 26;
  const sprintOn = options.sprintOn ?? 0.5;
  const sprintOff = options.sprintOff ?? 0.08;
  const dropAbove = options.dropAbove ?? 4;
  const airSpeed = options.airSpeed ?? 8;
  const airLookahead = options.airLookahead ?? 8;
  const stuckFrames = options.stuckFrames ?? 45;
  const stuckSpeed = options.stuckSpeed ?? 1.5;
  const fastAirSpeed = options.fastAirSpeed;
  const fastAirSlope = options.fastAirSlope ?? 0.25;
  const fastAirProbe = options.fastAirProbe ?? 24;
  const probe = { x: 0, y: 0, z: 0 };
  const gapJumpLead = options.gapJumpLead;
  const gapJumpHold = options.gapJumpHold ?? 6;
  const insideLine = options.insideLine ?? 0;
  const insideTurn = options.insideTurn ?? 0.6;
  const boostEvery = options.boostEvery;
  const boostSlope = options.boostSlope ?? Infinity;
  let sinceBoost = 0;
  const beyond = { x: 0, y: 0, z: 0 };
  const state: ChainState = {
    points: [],
    source: null,
    cursor: 0,
    sprinting: false,
    stuck: 0,
    gaps: [],
    jumped: new Set(),
    gapHold: 0,
  };
  const target = { x: 0, y: 0, z: 0 };

  return (view: PilotView, out: PilotCommand): void => {
    if (view.frames !== state.source) rebuild(state, view.frames);
    out.moveX = 0;
    out.moveY = 1;
    out.pitch = 0;
    const { points } = state;
    if (points.length < 2) {
      out.buttons = 0;
      return;
    }

    let found = nearest(points, state.cursor - SEARCH_BEHIND, state.cursor + SEARCH_AHEAD, view.x, view.z);
    if (found.d2 > LOST_DISTANCE * LOST_DISTANCE) found = nearest(points, 0, points.length - 2, view.x, view.z);
    state.cursor = found.i;

    const a = points[found.i];
    const b = points[found.i + 1];
    const floorY = a.y + (b.y - a.y) * found.t;
    const airborne = view.y - floorY > dropAbove;

    const reach = airborne ? airLookahead : lookahead;
    walk(points, found.i, found.t, reach, target);
    let gentle = true;
    if (boostSlope !== Infinity) {
      walk(points, found.i, found.t, fastAirProbe, probe);
      gentle = (floorY - probe.y) / fastAirProbe <= boostSlope;
    }
    if (insideLine > 0 && !airborne && gentle) {
      // The line's direction here and at the aim point; their difference points into the bend.
      walk(points, found.i, found.t, reach + 4, beyond);
      const hx = b.x - a.x;
      const hz = b.z - a.z;
      const hl = Math.hypot(hx, hz);
      const ax = beyond.x - target.x;
      const az = beyond.z - target.z;
      const al = Math.hypot(ax, az);
      if (hl > 1e-6 && al > 1e-6) {
        const t0x = hx / hl;
        const t0z = hz / hl;
        const t1x = ax / al;
        const t1z = az / al;
        const turn = Math.asin(Math.max(-1, Math.min(1, t0x * t1z - t0z * t1x)));
        // Into the bend: the part of (t1 − t0) across t1.
        let nx = t1x - t0x;
        let nz = t1z - t0z;
        const along = nx * t1x + nz * t1z;
        nx -= along * t1x;
        nz -= along * t1z;
        const nl = Math.hypot(nx, nz);
        if (nl > 1e-6) {
          const offset = insideLine * Math.min(1, Math.abs(turn) / insideTurn);
          target.x += (nx / nl) * offset;
          target.z += (nz / nl) * offset;
        }
      }
    }
    out.yaw = yawToward(target.x - view.x, target.z - view.z);

    if (state.sprinting) {
      if (view.stamina < sprintOff) state.sprinting = false;
    } else if (view.stamina > sprintOn) {
      state.sprinting = true;
    }
    if (airborne) {
      state.stuck = 0;
      let cap = airSpeed;
      if (fastAirSpeed !== undefined) {
        walk(points, found.i, found.t, fastAirProbe, probe);
        if ((floorY - probe.y) / fastAirProbe <= fastAirSlope) cap = fastAirSpeed;
      }
      out.moveY = view.speed < cap ? 1 : 0;
      out.buttons = 0;
      return;
    }
    state.stuck = view.speed < stuckSpeed ? state.stuck + 1 : 0;
    let buttons = state.sprinting && view.speed < targetSpeed ? InputButton.SPRINT : 0;
    if (boostEvery !== undefined) {
      sinceBoost += 1;
      if (sinceBoost >= boostEvery && gentle) {
        sinceBoost = 0;
        buttons |= InputButton.JUMP;
      }
    }
    // Wedged on a step or a lip: a human jumps it. Held for a few frames, then released (the jump needs an edge).
    if (state.stuck > stuckFrames && (state.stuck - stuckFrames) % 30 < 6) buttons |= InputButton.JUMP;
    if (gapJumpLead !== undefined) {
      for (const gap of state.gaps) {
        if (state.jumped.has(gap)) continue;
        if (distanceToKey(points, found.i, found.t, gap, gapJumpLead) <= gapJumpLead) {
          state.jumped.add(gap);
          state.gapHold = gapJumpHold;
        }
      }
      if (state.gapHold > 0) {
        state.gapHold -= 1;
        buttons |= InputButton.JUMP;
      }
    }
    out.buttons = buttons;
  };
}

/** A centreline pilot over `run`. */
export function centrelinePilot(run: HeadlessRun, options: CentrelineOptions = {}): Pilot {
  return createPilot(run, 'centreline', centrelinePolicy(options));
}

/** Where a body is on the live centreline: polyline segment `i`, fraction `t`, the floor's height there. */
export interface CentrelineFix {
  i: number;
  t: number;
  floorY: number;
}

/**
 * The same pursuit geometry for another vehicle's policy (the raft's): the live centreline as a
 * polyline, the body's place on it, and points ahead along it. One per policy (it keeps a cursor).
 */
export interface CentrelineTracker {
  /** Place `view` on the centreline; null while the treadmill has published too little. */
  locate(view: Pick<PilotView, 'frames' | 'x' | 'z'>): CentrelineFix | null;
  /** The point `distance` m of horizontal arclength down the line from `fix`. */
  ahead(fix: CentrelineFix, distance: number, out: { x: number; y: number; z: number }): void;
}

export function createCentrelineTracker(): CentrelineTracker {
  const state: ChainState = {
    points: [],
    source: null,
    cursor: 0,
    sprinting: false,
    stuck: 0,
    gaps: [],
    jumped: new Set(),
    gapHold: 0,
  };
  const fix: CentrelineFix = { i: 0, t: 0, floorY: 0 };
  return {
    locate(view) {
      if (view.frames !== state.source) rebuild(state, view.frames);
      const { points } = state;
      if (points.length < 2) return null;
      let found = nearest(points, state.cursor - SEARCH_BEHIND, state.cursor + SEARCH_AHEAD, view.x, view.z);
      if (found.d2 > LOST_DISTANCE * LOST_DISTANCE) found = nearest(points, 0, points.length - 2, view.x, view.z);
      state.cursor = found.i;
      const a = points[found.i];
      const b = points[found.i + 1];
      fix.i = found.i;
      fix.t = found.t;
      fix.floorY = a.y + (b.y - a.y) * found.t;
      return fix;
    },
    ahead(at, distance, out) {
      walk(state.points, at.i, at.t, distance, out);
    },
  };
}
