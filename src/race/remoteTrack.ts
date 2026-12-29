/**
 * remoteTrack.ts — the other boat's last few seconds, played back smoothly (#671).
 *
 * Packets land when the network lets them. The boat is drawn a little behind the newest one
 * (PLAYBACK_DELAY_SEC), so there is nearly always a sample on both sides of the moment it is drawn
 * at, and it is drawn by the ghosts' own interpolation. The playhead runs at real time and leans
 * towards where the packets say it should be; it never passes the newest sample, so a boat whose
 * packets stop (a pause, a lost line) stays where it last was.
 *
 * Its clock is the page's (`nowMs`, performance.now), not the sim's, and nothing it holds is
 * readable from the sim's layers (scripts/check-dependency-direction.mjs).
 */
import { GHOST_CODEC_VERSION, GHOST_FLOATS_PER_SAMPLE, GHOST_SAMPLE_HZ, type DecodedGhost } from '../systems/ghost/ghostCodec';
import { interpolateGhost, type GhostPose } from '../systems/ghost/ghostPlayback';
import { RACE_POSE_HZ, type PosePacket } from './poseStream';

/** How far behind the newest sample the boat is drawn: two samples, and room for jitter. */
export const PLAYBACK_DELAY_SEC = 0.12;
/** Off by more than this, the playhead jumps instead of leaning. */
const SNAP_SEC = 0.6;
/** How fast it leans: the time in which it closes ~2/3 of the difference. */
const LEAN_SEC = 0.35;
/** Samples held; the oldest half goes when it is full. */
const WINDOW = 128;
const F = GHOST_FLOATS_PER_SAMPLE;

export interface RemoteTrack {
  push(packet: PosePacket, nowMs: number): void;
  /** The pose to draw at `nowMs` into `out`; null until there is one. */
  poseAt(nowMs: number, out: GhostPose): GhostPose | null;
  /** The newest sample's time on the other run's clock, ms. */
  newestMs(): number;
}

export function createRemoteTrack(): RemoteTrack {
  const samples = new Float32Array(WINDOW * F);
  const edge = new Float32Array(WINDOW);
  const view: DecodedGhost = { samples, edge, sampleCount: 0, codecVersion: GHOST_CODEC_VERSION };
  /** The sample number of window slot 0. */
  let base = 0;
  let newest = 0;
  let newestAt = 0;
  let playhead = 0;
  let drawnAt: number | null = null;

  /** The interpolation reads up to the end of `samples`, so that has to be the end of the track. */
  const hold = (count: number) => {
    view.sampleCount = count;
    view.samples = samples.subarray(0, count * F);
  };

  /** Make room for sample `n`, dropping the oldest. */
  const slide = (n: number) => {
    const drop = Math.max(n - base - WINDOW / 2, 0);
    const kept = Math.max(view.sampleCount - drop, 0);
    samples.copyWithin(0, drop * F, (drop + kept) * F);
    edge.copyWithin(0, drop, drop + kept);
    base += drop;
    hold(kept);
  };

  const copySlot = (from: number, to: number) => {
    samples.copyWithin(to * F, from * F, (from + 1) * F);
    edge[to] = edge[from]!;
  };

  const write = (n: number, packet: PosePacket, index: number) => {
    if (view.sampleCount === 0) base = n;
    if (n < base) return;
    if (n - base >= WINDOW) slide(n);
    if (view.sampleCount === 0) base = n;
    const slot = n - base;
    // Lost for good: the boat is held over the hole, then moves on from its far side.
    for (let hole = view.sampleCount; hole < slot; hole += 1) copySlot(hole - 1, hole);
    samples.set(packet.track.samples.subarray(index * F, (index + 1) * F), slot * F);
    edge[slot] = packet.track.edge[index] ?? 0;
    if (slot >= view.sampleCount) hold(slot + 1);
  };

  return {
    push(packet, nowMs) {
      const count = packet.track.sampleCount;
      for (let i = 0; i < count; i += 1) write(packet.newest - (count - 1 - i), packet, i);
      if (packet.newest <= newest) return;
      newest = packet.newest;
      newestAt = nowMs;
    },
    poseAt(nowMs, out) {
      if (view.sampleCount === 0) return null;
      const newestSec = newest / RACE_POSE_HZ;
      const target = Math.min(newestSec, newestSec - PLAYBACK_DELAY_SEC + (nowMs - newestAt) / 1000);
      const passed = drawnAt === null ? 0 : (nowMs - drawnAt) / 1000;
      drawnAt = nowMs;
      const next = playhead + passed;
      const off = target - next;
      playhead = Math.min(newestSec, Math.abs(off) > SNAP_SEC ? target : next + off * (1 - Math.exp(-passed / LEAN_SEC)));
      // The ghosts' interpolation reads a 10 Hz track; this one is sampled faster.
      return interpolateGhost(view, (playhead - base / RACE_POSE_HZ) * (RACE_POSE_HZ / GHOST_SAMPLE_HZ), out);
    },
    newestMs: () => (newest / RACE_POSE_HZ) * 1000,
  };
}
