/**
 * novice.ts — a player still learning the river (#577 C.2).
 *
 * The cautious pilot (centreline pursuit, holds short of a telegraphing hazard) seen through a
 * slower, noisier pair of hands:
 *
 *   - reaction delay: the command a frame acts on is the one decided `reactionFrames` ago
 *     (default 15, a quarter second) — the policy decides on what it sees now, the hands catch up;
 *   - aim noise: the heading wanders, a smooth random walk of `aimNoise` radians around the
 *     intended yaw (a player does not hold a perfect line);
 *   - slips: each frame, with probability `slipChance`, the forward push is dropped for
 *     `slipFrames` frames (a released key, a glance at the HUD);
 *   - a timid sprint: on only above `sprintOn` 0.8 stamina.
 *
 * Every draw comes from `createRng(seed)` (math/random.ts), so a novice run is deterministic per
 * seed: `--seeds 3` is three different novices, each repeatable.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { createRng } from '../../../math/random';
import { cautiousPolicy, type CautiousOptions } from './cautious';
import { createPilot, type Pilot, type PilotCommand, type PilotPolicy } from './pilot';
import type { HeadlessRun } from '../createHeadlessRun';

export interface NoviceOptions extends CautiousOptions {
  /** Seed of the novice's noise (default 1). */
  seed?: number;
  /** Frames between seeing and acting (default 15). */
  reactionFrames?: number;
  /** Standard size of the heading wander, radians (default 0.12). */
  aimNoise?: number;
  /** Chance per frame of a slip (default 0.004: about one every 4 s). */
  slipChance?: number;
  /** Frames a slip lasts (default 20). */
  slipFrames?: number;
}

export function novicePolicy(options: NoviceOptions = {}): PilotPolicy {
  const rng = createRng(options.seed ?? 1);
  const reaction = Math.max(0, Math.floor(options.reactionFrames ?? 15));
  const aimNoise = options.aimNoise ?? 0.12;
  const slipChance = options.slipChance ?? 0.004;
  const slipFrames = Math.max(1, Math.floor(options.slipFrames ?? 20));
  const decide = cautiousPolicy({ sprintOn: 0.8, ...options });

  // A ring of the last `reaction + 1` decisions; the hands act on the oldest.
  const ring: PilotCommand[] = Array.from({ length: reaction + 1 }, () => ({ moveX: 0, moveY: 0, buttons: 0, yaw: 0, pitch: 0 }));
  let head = 0;
  let filled = 0;
  let wander = 0;
  let slip = 0;

  return (view, out) => {
    const now = ring[head];
    decide(view, now);
    head = (head + 1) % ring.length;
    filled = Math.min(filled + 1, ring.length);
    // Until the ring is full the hands still act on the first decision (the run's opening beat).
    const acted = filled < ring.length ? ring[0] : ring[head];

    // An Ornstein–Uhlenbeck-ish walk: pulled back to 0, kicked by a uniform draw.
    wander += -0.02 * wander + (rng() - 0.5) * aimNoise * 0.35;
    if (slip > 0) slip -= 1;
    else if (rng() < slipChance) slip = slipFrames;

    out.moveX = acted.moveX;
    out.moveY = slip > 0 ? 0 : acted.moveY;
    out.buttons = acted.buttons;
    out.yaw = acted.yaw + wander;
    out.pitch = acted.pitch;
  };
}

/** A novice over `run`. */
export function novicePilot(run: HeadlessRun, options: NoviceOptions = {}): Pilot {
  return createPilot(run, 'novice', novicePolicy(options));
}
