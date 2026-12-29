/**
 * raft.test.ts — the raft paddlers' decisions on a hand-built view (#577 C.2).
 *
 * The policies read a `PilotView` and write a `PilotCommand`; nothing here runs a world. A
 * straight river down −Z, the raft on its centreline, and the cases a player meets: off the line
 * across the river (A / D toward it), the nose off the aim (a one-sided stroke on the far side),
 * lined up (a straight push on both paddles, then a rest the stamina needs), carried by the
 * current (the cautious paddler rests), and a telegraphing hazard ahead (brake, no strokes).
 */
import { describe, expect, it } from 'vitest';
import type { SegmentFrame } from '../../../systems/map/segmentFrames';
import type { LiveHazard } from '../../../systems/hazards/hazardLive';
import type { PilotCommand, PilotView } from './pilot';
import { raftCautiousPolicy, raftNovicePolicy, raftPolicy, raftRacerPolicy } from './raft';

/** Segment `index` of a straight river: 100 m down −Z per segment, flat. */
function straightFrame(index: number): SegmentFrame {
  const samples: Array<[number, number, number]> = [];
  for (let j = 0; j <= 32; j += 1) samples.push([0, 0, -(index * 100 + (j / 32) * 100)]);
  return { index, zStart: -index * 100, zEnd: -(index + 1) * 100, pathYMin: 0, pathYMax: 0, samples };
}

const FRAMES = [straightFrame(0), straightFrame(1), straightFrame(2)];

function view(over: Partial<PilotView> = {}): PilotView {
  return {
    x: 0, y: 0, z: -10,
    vx: 0, vy: 0, vz: 0,
    speed: 0,
    heading: 0,
    yawRate: 0,
    stamina: 1,
    segmentIndex: 0,
    frame: 0,
    frames: FRAMES,
    flow: { wet: true, speed: 0, dirX: 0, dirZ: -1, depth: 1 },
    hazards: [],
    afloat: [],
    rocks: [],
    raftMode: { mode: 'raft', capsizeWarning: false, portageSeconds: null, inWater: false, toRaftX: 0, toRaftZ: 0, nearRaft: false, upsideDown: false, rollWindow: false },
    lesson: { id: null, bailed: false, ahead: null },
    ...over,
  };
}

const command = (): PilotCommand => ({ moveX: 0, moveY: 0, buttons: 0, yaw: 0, pitch: 0, paddleL: 0, paddleR: 0 });

describe('raft paddler', () => {
  it('steers round a floating log on its line, and leaves one off to the side alone', () => {
    const steer = (afloat: PilotView['afloat']): number => {
      const out = command();
      // Strokes own their frame; the steer shows between them.
      const policy = raftPolicy();
      policy(view({ afloat }), out);
      policy(view({ afloat, frame: 1 }), out);
      return out.moveX;
    };
    expect(steer([])).toBe(0);
    // Just left of the line (−X): pass it on the right. And the mirror image.
    expect(steer([{ x: -0.5, z: -16 }])).toBe(1);
    expect(steer([{ x: 0.5, z: -16 }])).toBe(-1);
    expect(steer([{ x: 6, z: -16 }])).toBe(0);
    expect(steer([{ x: 0, z: -4 }])).toBe(0);
  });

  it('lined up and slow: both paddles push, then rests between strokes', () => {
    const policy = raftCautiousPolicy({ strokeEvery: 10 });
    const out = command();
    policy(view(), out);
    expect([out.paddleL, out.paddleR]).toEqual([1, 1]);
    expect(out.moveX).toBe(0);
    policy(view(), out);
    expect([out.paddleL, out.paddleR]).toEqual([0, 0]);
    // The next stroke comes `strokeEvery` frames after the last began.
    for (let i = 0; i < 8; i += 1) policy(view(), out);
    expect([out.paddleL, out.paddleR]).toEqual([0, 0]);
    policy(view(), out);
    expect([out.paddleL, out.paddleR]).toEqual([1, 1]);
  });

  it('off the line across the river: A / D toward it between strokes', () => {
    const policy = raftCautiousPolicy();
    const out = command();
    policy(view(), out); // the opening stroke
    policy(view({ x: 3 }), out);
    expect(out.moveX).toBe(-1);
    policy(view({ x: -3 }), out);
    expect(out.moveX).toBe(1);
    // Drifting back toward the line already: the lead holds off.
    policy(view({ x: 1, vx: -1.5 }), out);
    expect(out.moveX).toBe(0);
  });

  it('nose off the aim: a one-sided stroke on the far side turns it back', () => {
    // Nose turned right (toward +X, yaw −0.9): the right paddle turns the hull left.
    let out = command();
    raftCautiousPolicy()(view({ heading: -0.9 }), out);
    expect([out.paddleL, out.paddleR]).toEqual([0, 1]);
    out = command();
    raftCautiousPolicy()(view({ heading: 0.9 }), out);
    expect([out.paddleL, out.paddleR]).toEqual([1, 0]);
  });

  it('carried by the current: the cautious paddler rests, the racer still strokes', () => {
    const carried = view({ flow: { wet: true, speed: 5, dirX: 0, dirZ: -1, depth: 1 } });
    const cautious = command();
    raftCautiousPolicy()(carried, cautious);
    expect([cautious.paddleL, cautious.paddleR]).toEqual([0, 0]);
    const racer = command();
    raftRacerPolicy()(carried, racer);
    expect([racer.paddleL, racer.paddleR]).toEqual([1, 1]);
  });

  it('a telegraphing hazard ahead: brake, no strokes; the racer ignores it', () => {
    const hazard: LiveHazard = {
      id: 'h', kind: 'damRelease', segmentIndex: 0, phase: 'telegraph', secondsLeft: 3,
      anchor: [0, 0, -20], radius: 6, stage: 1,
    };
    const ahead = view({ hazards: [hazard] });
    const cautious = command();
    raftCautiousPolicy()(ahead, cautious);
    expect(cautious.moveY).toBe(-1);
    expect([cautious.paddleL, cautious.paddleR]).toEqual([0, 0]);
    const racer = command();
    raftRacerPolicy()(ahead, racer);
    expect(racer.moveY).toBe(0);
    expect([racer.paddleL, racer.paddleR]).toEqual([1, 1]);
  });

  it('holds nothing before the treadmill has published a river', () => {
    const out = command();
    raftPolicy()(view({ frames: [] }), out);
    expect(out).toEqual(command());
  });

  it('the novice: late, and the same hands for the same seed', () => {
    const run = (seed: number) => {
      const policy = raftNovicePolicy({ seed, reactionFrames: 5 });
      const trace: string[] = [];
      for (let f = 0; f < 400; f += 1) {
        const out = command();
        policy(view({ frame: f, x: Math.sin(f / 30) * 4 }), out);
        trace.push(`${out.moveX}${out.paddleL}${out.paddleR}`);
      }
      return trace.join(',');
    };
    expect(run(1)).toBe(run(1));
    expect(run(1)).not.toBe(run(2));
    // The first decisions reach the hands only after the reaction delay: frame 0's stroke is acted on late.
    const policy = raftNovicePolicy({ seed: 1, reactionFrames: 5, missChance: 0 });
    const out = command();
    const strokes: number[] = [];
    for (let f = 0; f < 8; f += 1) {
      policy(view({ frame: f }), out);
      strokes.push(out.paddleL ?? 0);
    }
    expect(strokes).toEqual([1, 1, 1, 1, 1, 1, 0, 0]);
  });
});
