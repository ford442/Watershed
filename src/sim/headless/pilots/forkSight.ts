/**
 * forkSight.ts — how a pilot takes a fork (#684 B).
 *
 * Every pilot follows the river it sees (`PilotView.frames`), and on an expedition's fork that is
 * the middle of the pool: straight between the two gates. So a pilot sees the pool's last segment
 * bend toward the gate it means to take, as a player's eye does, and steers there as it steers
 * anywhere: runner, raft and kayak alike, with their own noise and drift. Which gate the run then
 * gets is still where the vehicle crosses.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type { SegmentFrame } from '../../../systems/map/segmentFrames';
import type { Channel } from '../../../systems/expedition/channelPlan';
import { getExpeditionView, type ForkAhead } from '../../../systems/expedition/expeditionRun';
import type { HeadlessRun } from '../createHeadlessRun';

/** Metres off the centreline a pilot aims at the gates: well inside one, in the pool's deep water. */
const ASIDE = 8;
/** Path fraction of the segment by which it is all the way over. */
const OVER_BY = 0.6;

/** Which gate: the run's own list, in the order the forks come, then left and right in turn. */
function pick(run: HeadlessRun, seed: number, fork: ForkAhead): Channel {
  const taken = getExpeditionView(run.ctx.run).reaches.length - 1;
  return run.options.expedition?.forks?.[taken] ?? (((seed + fork.depth) & 1) as Channel);
}

function toward(frame: SegmentFrame, channel: Channel): SegmentFrame {
  const last = frame.samples.length - 1;
  const aside = channel === 0 ? -ASIDE : ASIDE;
  return {
    ...frame,
    samples: frame.samples.map(([x, y, z], j) => [x + aside * Math.min(1, j / last / OVER_BY), y, z] as [number, number, number]),
  };
}

/** What `run`'s pilot sees of the treadmill's frames; the frames themselves on any river without forks. */
export function createForkSight(run: HeadlessRun): (frames: ReadonlyArray<SegmentFrame>) => ReadonlyArray<SegmentFrame> {
  let source: ReadonlyArray<SegmentFrame> | null = null;
  let at = -1;
  let seen: ReadonlyArray<SegmentFrame> = [];
  return (frames) => {
    const { seed, fork } = getExpeditionView(run.ctx.run);
    if (seed === null || !fork) return frames;
    if (frames !== source || fork.segment !== at) {
      source = frames;
      at = fork.segment;
      const channel = pick(run, seed, fork);
      seen = frames.map((frame) => (frame.index === at ? toward(frame, channel) : frame));
    }
    return seen;
  };
}
