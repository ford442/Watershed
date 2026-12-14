/**
 * hazardDebris — what an active logJam / iceBridge throws, as a pure function of
 * a seeded plan and the sim clock (#610).
 *
 * The plan is drawn once, on the step the hazard arms, from the run's stream
 * (hazardRuntime hands in a private `createRng` seeded by one draw of the run's
 * stream and the hazard's id), so it is the same plan in a real frame, a replay
 * and the headless campaign. From then on a piece's place is arithmetic on the
 * time since the hazard turned active — no integration, nothing to drift:
 *
 *  - **logJam**: log `i` sits in the jam at `lane[i]` until `startAt[i]`, then runs
 *    downstream at `speed` m/s, bobbing a little across its lane. Dangerous from
 *    the moment the hazard is active — a heap of loose logs, then logs in the
 *    current — while it is inside the hazard's reach.
 *  - **iceBridge**: chunk `i` hangs in the span at `(along[i], lane[i])`, lets go
 *    at `startAt[i]` and falls `ICE_DROP_HEIGHT` at `speed` m/s. Dangerous from
 *    when it is within head height of the water until `ICE_IMPACT_SECONDS`
 *    after it lands; then it lies there, harmless rubble.
 *
 * The player is reached when they overlap a dangerous piece (`size` + the
 * player's own radius, horizontal). The poses are written, in place, to the
 * buffer hazardLive publishes (`x, y, z, radius, state, lift` per piece) for the
 * telegraph renderer; nothing here allocates per step.
 */
import { WATER_LEVEL } from '../../constants/game';
import type { Rng } from '../../math/random';
import { pathPointAt, type DownstreamPath } from './hazardPath';
import type { HazardDebris, HazardKind } from './hazardTypes';

/** Floats per piece in the published buffer: x, y, z, radius, state, height above the water. */
export const DEBRIS_STRIDE = 6;
export const DEBRIS_WAITING = 0;
export const DEBRIS_MOVING = 1;
export const DEBRIS_DOWN = 2;

/** Metres a bridge chunk falls from the span to the water. */
export const ICE_DROP_HEIGHT = 9;
/** Seconds a landed chunk still reaches the player. */
export const ICE_IMPACT_SECONDS = 0.6;
/** A falling chunk reaches the player once it is under this height above the water, m. */
export const ICE_HEAD_HEIGHT = 2.2;
/** Share of the active phase over which pieces let go (logs from the jam, chunks from the span). */
export const LOG_RELEASE_SHARE = 0.4;
export const ICE_RELEASE_SHARE = 0.6;
/** Metres of the span's thickness the chunks hang over, either side of the anchor. */
export const ICE_SPAN_HALF_THICKNESS = 3;
/** The player's own horizontal radius against a piece's. */
export const DEBRIS_PLAYER_RADIUS = 0.7;
/** How far a log bobs across its lane, m, and how fast (rad/s). */
const LOG_BOB = 0.6;
const LOG_BOB_RATE = 1.3;

export interface DebrisPlan {
  readonly kind: HazardKind;
  readonly count: number;
  /** Metres right of the centreline each piece takes. */
  readonly lane: Float32Array;
  /** Sim seconds after `active` begins at which the piece lets go. */
  readonly startAt: Float32Array;
  /** Metres downstream of the anchor a chunk hangs (a log starts in the jam at 0). */
  readonly along: Float32Array;
  /** Bob phase of a log, radians. */
  readonly phase: Float32Array;
}

/**
 * The plan for `debris` over an `activeSeconds` phase. Lanes are stratified
 * across `±spread` and shuffled, so the pieces cover the channel but not in
 * order; release times are stratified over the release share, jittered.
 */
export function planDebris(kind: HazardKind, debris: HazardDebris, activeSeconds: number, draw: Rng): DebrisPlan {
  const n = Math.max(1, debris.count);
  const lane = new Float32Array(n);
  const startAt = new Float32Array(n);
  const along = new Float32Array(n);
  const phase = new Float32Array(n);
  const share = (kind === 'iceBridge' ? ICE_RELEASE_SHARE : LOG_RELEASE_SHARE) * activeSeconds;
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(draw() * (i + 1));
    const held = order[i]!;
    order[i] = order[j]!;
    order[j] = held;
  }
  for (let i = 0; i < n; i += 1) {
    const slot = order[i]!;
    lane[i] = -debris.spread + ((slot + 0.2 + draw() * 0.6) / n) * 2 * debris.spread;
    startAt[i] = ((i + draw() * 0.7) / n) * share;
    along[i] = kind === 'iceBridge' ? (draw() * 2 - 1) * ICE_SPAN_HALF_THICKNESS : 0;
    phase[i] = draw() * Math.PI * 2;
  }
  return { kind, count: n, lane, startAt, along, phase };
}

/** Seconds a bridge chunk takes to fall. */
export const iceFallSeconds = (debris: HazardDebris): number => ICE_DROP_HEIGHT / Math.max(1e-3, debris.speed);

// run-state: scratch — written before every read, inside one call
const point: [number, number, number] = [0, 0, 0];

/**
 * Pose every piece `tau` sim seconds after the hazard turned active (negative =
 * not yet: the jam holds, the span hangs) into `out`, and say whether any
 * dangerous piece overlaps the player at (`px`, `pz`). `reach` is how far down
 * the path a log still counts (the hazard's `radius`).
 */
export function poseDebris(
  plan: DebrisPlan,
  debris: HazardDebris,
  path: DownstreamPath,
  tau: number,
  reach: number,
  px: number,
  pz: number,
  out: Float32Array,
): boolean {
  const ice = plan.kind === 'iceBridge';
  const fall = iceFallSeconds(debris);
  const hitRadius = debris.size + DEBRIS_PLAYER_RADIUS;
  let reached = false;
  for (let i = 0; i < plan.count; i += 1) {
    const age = tau - plan.startAt[i]!;
    let along = plan.along[i]!;
    let lift = 0;
    let state = DEBRIS_WAITING;
    let dangerous = false;
    let lateral = plan.lane[i]!;
    if (ice) {
      if (age >= 0) {
        const fallen = Math.min(1, age / fall);
        lift = ICE_DROP_HEIGHT * (1 - fallen);
        state = age < fall + ICE_IMPACT_SECONDS ? DEBRIS_MOVING : DEBRIS_DOWN;
        dangerous = lift <= ICE_HEAD_HEIGHT && age < fall + ICE_IMPACT_SECONDS;
      } else {
        lift = ICE_DROP_HEIGHT;
      }
    } else if (age >= 0) {
      along = debris.speed * age;
      lateral += LOG_BOB * Math.sin(age * LOG_BOB_RATE + plan.phase[i]!);
      state = along <= reach ? DEBRIS_MOVING : DEBRIS_DOWN;
      dangerous = state === DEBRIS_MOVING;
    } else {
      // Still in the jam: once the hazard is active the jam is a heap of loose logs.
      dangerous = tau >= 0;
    }
    pathPointAt(path, along, lateral, point);
    const o = i * DEBRIS_STRIDE;
    out[o] = point[0];
    out[o + 1] = point[1] + WATER_LEVEL + lift;
    out[o + 2] = point[2];
    out[o + 3] = debris.size;
    out[o + 4] = state;
    out[o + 5] = lift;
    if (dangerous && Math.hypot(px - point[0], pz - point[2]) <= hitRadius) reached = true;
  }
  return reached;
}
