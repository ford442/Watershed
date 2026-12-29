/** The race's pure parts (#671): the contract, the messages, the clocks, the gap, the pose stream. */
import { describe, expect, it } from 'vitest';
import { GHOST_FLOATS_PER_SAMPLE, type GhostSample } from '../systems/ghost/ghostCodec';
import type { GhostPose } from '../systems/ghost/ghostPlayback';
import { ASSIST_GAME_SPEED, NO_ASSISTS } from '../systems/settings/access';
import { createClockSync } from './clockSync';
import { createPoseSender, POSE_STEP_INTERVAL, readPosePacket } from './poseStream';
import { buildKey, isRaceTerms, judgeTerms, runKey } from './raceContract';
import { raceGap, splitTable, type RaceProgress } from './raceGap';
import { readRaceMessage } from './raceProtocol';
import { createRemoteTrack, PLAYBACK_DELAY_SEC } from './remoteTrack';
import { SIDE, TERMS } from '../testing/raceTestKit';

describe('judgeTerms', () => {
  it('takes its own river back, and names what differs', () => {
    expect(judgeTerms(TERMS, SIDE)).toBeNull();
    expect(judgeTerms(TERMS, { ...SIDE, map: null, mapRevision: null })).toBe('map');
    expect(judgeTerms(TERMS, { ...SIDE, mapRevision: 'bbbb2222' })).toBe('map');
    expect(judgeTerms({ ...TERMS, river: 'feedbeef' }, SIDE)).toBe('river');
    expect(judgeTerms({ ...TERMS, conditions: { ...TERMS.conditions, temperature: 30 } }, SIDE)).toBe('weather');
    expect(judgeTerms({ ...TERMS, assists: 2 }, SIDE)).toBe('assists');
  });

  it('holds the game speed to its value, not only to being on', () => {
    const slow = { ...TERMS, assists: ASSIST_GAME_SPEED, gameSpeed: 0.8 };
    expect(judgeTerms(slow, { ...SIDE, assists: { ...NO_ASSISTS, gameSpeed: 0.8 } })).toBeNull();
    expect(judgeTerms(slow, { ...SIDE, assists: { ...NO_ASSISTS, gameSpeed: 0.7 } })).toBe('assists');
  });

  it('reads two builds, and two runs, apart by what a run is made of', () => {
    const build = { abi: 16, wasm: 'a'.repeat(64), sim: 'cafe0001' };
    expect(buildKey(build)).not.toBe(buildKey({ ...build, sim: 'cafe0002' }));
    const setup = {
      mapId: 'meander',
      mapRevision: 'aaaa1111',
      river: null,
      vehicle: 'runner' as const,
      seed: 1,
      launchHour: 6,
      quality: 'high' as const,
      conditions: TERMS.conditions,
      assists: 0,
      journeyMode: 'single' as const,
      loadoutId: 'standard',
      placedCacheIds: [],
    } as unknown as Parameters<typeof runKey>[0];
    expect(runKey(setup, 'x')).toBe(runKey({ ...setup, vehicle: 'raft' }, 'x')); // each player's own
    expect(runKey(setup, 'x')).not.toBe(runKey({ ...setup, seed: 2 }, 'x'));
  });
});

describe('readRaceMessage', () => {
  const text = (m: unknown) => JSON.stringify(m);

  it('reads a message it knows', () => {
    for (const m of [
      { t: 'hello', build: 'x' },
      { t: 'terms', terms: TERMS, level: null },
      { t: 'lobby', vehicle: 'raft', ready: true },
      { t: 'split', race: 1, segment: 3, tMs: 1200.5 },
      { t: 'standing', race: 1, standing: 'paused' },
      { t: 'bye' },
    ]) {
      expect(readRaceMessage(text(m))).toEqual(m);
    }
  });

  it('drops what is not one', () => {
    for (const m of [
      'not json',
      'null',
      text({ t: 'constructor' }),
      text({ t: 'lobby', vehicle: 'submarine', ready: true }),
      text({ t: 'split', race: 1, segment: -1, tMs: 5 }),
      text({ t: 'split', race: 1, segment: 1, tMs: null }),
      text({ t: 'refuse', reason: '<b>' }),
      text({ t: 'terms', terms: { ...TERMS, launchHour: 24 }, level: null }),
      text({ t: 'terms', terms: { ...TERMS, gameSpeed: 0 }, level: null }),
    ]) {
      expect(readRaceMessage(m), m).toBeNull();
    }
    expect(isRaceTerms({ ...TERMS, conditions: {} })).toBe(false);
  });
});

describe('createClockSync', () => {
  it('reads the offset off the quickest round trip', () => {
    const clock = createClockSync();
    expect(clock.toLocal(5_000)).toBeNull();
    clock.pong(100, 5_300, 300); // 200 ms there and back, answered late: 100 ms wrong
    expect(clock.toLocal(5_100)).toBe(0);
    clock.pong(400, 5_410, 420); // 20 ms: theirs is 5 000 ahead
    clock.pong(500, 5_900, 1_100);
    expect(clock.toLocal(6_000)).toBe(1_000);
    expect(clock.roundTrip()).toBe(20);
  });
});

const progress = (times: number[], nowMs: number, finishMs: number | null = null): RaceProgress => ({
  splits: times.map((tMs, i) => ({ segment: i + 1, tMs })),
  nowMs,
  finishMs,
});

describe('raceGap', () => {
  it('has nothing to say before the first split', () => {
    expect(raceGap(progress([], 500), progress([], 480))).toBeNull();
  });

  it('is the difference at the last common split, mine minus theirs', () => {
    expect(raceGap(progress([1_000, 2_400], 2_500), progress([1_100, 2_300], 2_450))).toEqual({ kind: 'split', gapMs: 100, segment: 2 });
  });

  it('grows behind a boat that is late at the next split', () => {
    // They passed split 2 at 2 000; I am at 3 000 and have not.
    expect(raceGap(progress([1_000], 3_000), progress([1_100, 2_000], 2_950))).toEqual({ kind: 'open', gapMs: 1_000, segment: 2 });
    expect(raceGap(progress([1_100, 2_000], 2_950), progress([1_000], 3_000))).toEqual({ kind: 'open', gapMs: -1_000, segment: 2 });
  });

  it('keeps the known gap until the clock proves a larger one', () => {
    // 900 behind at split 1; 100 ms late at split 2 says nothing new.
    expect(raceGap(progress([1_900], 2_600), progress([1_000, 2_500], 2_600))).toEqual({ kind: 'split', gapMs: 900, segment: 1 });
  });

  it('ends as the difference of the two times', () => {
    expect(raceGap(progress([1_000], 9_000, 9_000), progress([1_000], 9_500, 9_500))).toEqual({ kind: 'finish', gapMs: -500, segment: null });
    // Over the line first: the other is behind by the time since.
    expect(raceGap(progress([1_000], 9_000, 9_000), progress([1_000], 9_700))).toEqual({ kind: 'open', gapMs: -700, segment: null });
  });

  it('lists the splits side by side', () => {
    expect(splitTable(progress([1_000, 2_000], 0).splits, progress([900], 0).splits)).toEqual([
      { segment: 1, mineMs: 1_000, theirsMs: 900, gapMs: 100 },
      { segment: 2, mineMs: 2_000, theirsMs: null, gapMs: null },
    ]);
  });
});

/** 10 m/s downstream. */
const poseAt = (steps: number): GhostSample => ({ px: 1, py: 2, pz: -steps / 6, qx: 0, qy: 0, qz: 0, qw: 1, edge: 0 });
const out = (): GhostPose => ({ px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, edge: 0 });

describe('the pose stream', () => {
  const packets = (steps: number): ArrayBuffer[] => {
    const sender = createPoseSender(4);
    const sent: ArrayBuffer[] = [];
    for (let n = 1; n <= steps; n += 1) {
      const packet = sender.sample(n, poseAt(n));
      if (packet) sent.push(packet);
    }
    return sent;
  };

  it('is a small packet 20 times a second, each covering the last two', () => {
    const sent = packets(60);
    expect(sent).toHaveLength(20);
    const read = readPosePacket(sent[9]!)!;
    expect(read.race).toBe(4);
    expect(read.newest).toBe(10);
    expect(read.track.sampleCount).toBe(3);
    expect(read.track.samples[2 * GHOST_FLOATS_PER_SAMPLE + 2]).toBeCloseTo(-30 / 6, 3);
    expect(sent[9]!.byteLength).toBeLessThan(300);
  });

  it('is read only when it is one', () => {
    const good = packets(9)[2]!;
    expect(readPosePacket(good)).not.toBeNull();
    expect(readPosePacket(new ArrayBuffer(0))).toBeNull();
    expect(readPosePacket(good.slice(0, 12))).toBeNull();
    expect(readPosePacket(new ArrayBuffer(4_096))).toBeNull();
    const bent = new Float32Array(good.slice(0));
    bent[bent.length - 3] = Number.NaN;
    expect(readPosePacket(bent.buffer)).toBeNull();
  });

  /** Feed `sent` at 20 Hz through `arrives`, drawing at 60 fps; the boat's z per frame. */
  const play = (sent: ArrayBuffer[], arrives: (i: number) => number | null, frames: number): number[] => {
    const track = createRemoteTrack();
    const at = sent.map((_, i) => arrives(i));
    const zs: number[] = [];
    for (let f = 0; f < frames; f += 1) {
      const now = (f * 1_000) / 60;
      at.forEach((when, i) => {
        if (when === null || when > now) return;
        at[i] = null;
        track.push(readPosePacket(sent[i]!)!, now);
      });
      const pose = track.poseAt(now, out());
      if (pose) zs.push(pose.pz);
    }
    return zs;
  };
  const SENT_EVERY = (POSE_STEP_INTERVAL * 1_000) / 60;

  it('moves the boat evenly a little behind the newest sample, through jitter and loss', () => {
    // Up to 40 ms late, every fourth packet lost.
    const zs = play(packets(600), (i) => (i % 4 === 3 ? null : (i + 1) * SENT_EVERY + ((i * 17) % 40)), 590);
    const moved = zs.slice(120).map((z, i, all) => (i === 0 ? 1 / 6 : all[i - 1]! - z));
    for (const step of moved) {
      expect(step).toBeGreaterThan(0.08);
      expect(step).toBeLessThan(0.26);
    }
    const lag = 590 / 6 + zs.at(-1)!;
    expect(lag / 10).toBeGreaterThan(PLAYBACK_DELAY_SEC * 0.7);
    expect(lag / 10).toBeLessThan(PLAYBACK_DELAY_SEC + 0.12);
  });

  it('leaves the boat where it last was when the packets stop', () => {
    const zs = play(packets(120), (i) => (i + 1) * SENT_EVERY, 400);
    expect(zs.at(-1)).toBeCloseTo(-120 / 6, 3);
    expect(zs.at(-1)).toBe(zs.at(-100));
  });

  it('takes a boat back after a long gap, and after more samples than it holds', () => {
    const sent = packets(3_000);
    const zs = play(sent, (i) => (i > 200 && i < 500 ? null : (i + 1) * SENT_EVERY), 2_990);
    expect(zs.at(-1)).toBeLessThan(-(2_990 - 30) / 6);
  });
});
