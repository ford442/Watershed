/**
 * simThread.campaign.test.ts — the sim thread's host against the runs it stands in for (#661 A).
 *
 * The rows go through the host the way the page sends them; what comes out must be the run the
 * harness (and so the page) makes of the same input. The rest are the facts the ADR's latency
 * argument stands on, read off a run: when an input reaches the velocity and the position, and
 * how far a pose carried along its velocity lands from the step the sim then takes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createInputFrame, InputButton } from '../../input/InputFrame';
import { SIM_DT } from '../core/SimCore';
import { activeRun } from '../core/runScope';
import { loadHeadlessNative } from '../headless/nativeNode';
import { RunStepField as I } from '../../systems/runRecord/runStepLog';
import { presentPose } from './posePresenter';
import { createSimThreadHost, type SimThreadHost } from './simThreadHost';
import { SimThreadLink, type SimThreadPort } from './simThreadLink';
import { SIM_THREAD_ROW, SimThreadField as F, type SimThreadRealm } from './simThreadProtocol';

/** headless.campaign.test.ts: the committed meander script (forward, sprinting), wherever it is stepped. */
const MEANDER_SPLITS = [
  [0, 11400],
  [1, 15400],
  [2, 19500],
  [3, 23500],
];
const MEANDER_CHECKSUMS = ['65fcb57e', '118b1329', '6280ddeb', 'a4da233b'];
const FORWARD = { moveY: 1, buttons: InputButton.SPRINT };

let host: SimThreadHost | null = null;
afterEach(() => {
  host?.dispose();
  host = null;
});

const startMeander = async () => {
  host = await createSimThreadHost({ mapId: 'meander', quality: 'medium' });
  return host;
};

interface Held {
  moveX?: number;
  moveY?: number;
  buttons?: number;
}

/** One frame of the page's: `held`, looking straight up −Z, `dt` seconds. */
function send(target: SimThreadHost, seq: number, held: Held, dt = SIM_DT): Float64Array {
  const row = new Float64Array(SIM_THREAD_ROW);
  row[I.MOVE_X] = held.moveX ?? 0;
  row[I.MOVE_Y] = held.moveY ?? 0;
  row[I.BUTTONS] = held.buttons ?? 0;
  row[I.QW] = 1;
  row[F.SEQ] = seq;
  row[F.DT] = dt;
  row[F.CLOCK] = seq * dt;
  target.step(row);
  return row;
}

const poseOf = (row: Float64Array) => [row[F.PX]!, row[F.PY]!, row[F.PZ]!] as const;
const apart = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

describe('sim thread host', () => {
  it('steps the scripted meander to the pinned splits and SWE checksums, in a run of its own', async () => {
    const pageRun = activeRun();
    const sim = await startMeander();
    for (let n = 1; n <= 1440; n += 1) send(sim, n, FORWARD);
    expect(sim.snapshot()).toMatchObject({ stepIndex: 1440, splits: MEANDER_SPLITS, checksums: MEANDER_CHECKSUMS });
    // The worker's own field, router and tile builds read the active run between rows.
    expect(activeRun()).toBe(pageRun);
  });

  it('puts an input in the velocity on its own step and in the position on the next', async () => {
    const sim = await startMeander();
    const twin = await createSimThreadHost({ mapId: 'meander', quality: 'medium' });
    try {
      for (let n = 1; n < 120; n += 1) {
        send(sim, n, {});
        send(twin, n, {});
      }
      const idle = [send(twin, 120, {}), send(twin, 121, {})];
      const pushed = [send(sim, 120, FORWARD), send(sim, 121, FORWARD)];
      const speed = (row: Float64Array) => [row[F.VX]!, row[F.VY]!, row[F.VZ]!];
      expect(apart(speed(pushed[0]!), speed(idle[0]!))).toBeGreaterThan(0.01);
      expect(poseOf(pushed[0]!)).toEqual(poseOf(idle[0]!));
      expect(apart(poseOf(pushed[1]!), poseOf(idle[1]!))).toBeGreaterThan(0);
      // And the row says so: this is what the latency measurement counts by.
      expect([F.VELOCITY_SEQ, F.POSITION_SEQ, F.PREV_SEQ].map((f) => pushed[1]![f])).toEqual([121, 120, 119]);
    } finally {
      twin.dispose();
    }
  });

  it('runs a 120 Hz page at 60 steps a second, and a 30 Hz one too', async () => {
    const sim = await startMeander();
    const fast = Array.from({ length: 120 }, (_, i) => send(sim, i + 1, FORWARD, SIM_DT / 2)[F.STEPS]);
    expect(fast.slice(0, 4)).toEqual([0, 1, 0, 1]);
    const slow = Array.from({ length: 30 }, (_, i) => send(sim, 121 + i, FORWARD, SIM_DT * 2));
    expect(slow.every((row) => row[F.STEPS] === 2)).toBe(true);
    expect(slow.at(-1)![F.STEP]).toBe(120);
  });

  it('drops a backlog past the substep clamp, as SimCore does', async () => {
    const sim = await startMeander();
    const row = send(sim, 1, FORWARD, 1);
    expect([row[F.STEPS], row[F.AHEAD]]).toEqual([5, 0]);
  });

  it('draws, extrapolated, where the next step puts the body, a contact aside', async () => {
    const sim = await startMeander();
    // Weaving wide enough to scrape the canyon walls from step 114 on.
    const drawn = { x: 0, y: 0, z: 0, seq: 0 };
    const errors: number[] = [];
    const moved: number[] = [];
    let row = send(sim, 1, FORWARD);
    for (let n = 2; n <= 900; n += 1) {
      presentPose('extrapolate', row, n * SIM_DT, drawn);
      const next = send(sim, n, { ...FORWARD, moveX: [0, 1, 0, -1][Math.floor(n / 50) % 4]! });
      errors.push(apart([drawn.x, drawn.y, drawn.z], poseOf(next)));
      moved.push(apart(poseOf(row), poseOf(next)));
      expect(drawn.seq).toBe(n - 1);
      row = next;
    }
    errors.sort((a, b) => a - b);
    // Nearly always one step of gravity, against the third of a metre a frame of latency is worth.
    expect(errors[Math.floor(errors.length * 0.95)]).toBeLessThan(0.005);
    // On the step a wall stops the body the pose overshoots into it, for one frame (ADR_SIM_THREAD.md).
    expect(errors.at(-1)).toBeGreaterThan(0.05);
    expect(errors.at(-1)).toBeLessThan(Math.max(...moved));
  });
});

describe('sim thread port', () => {
  it('serves a run to the page end of a real MessageChannel', async () => {
    const native = await loadHeadlessNative();
    const { port1, port2 } = new MessageChannel();
    (globalThis as SimThreadRealm).serveSimThread!(port2, native);
    let link!: SimThreadLink;
    await new Promise<void>((resolve, reject) => {
      link = new SimThreadLink(port1 as unknown as SimThreadPort, { onReady: resolve, onError: (e) => reject(new Error(e)) }, true);
      link.start({ mapId: 'meander', quality: 'medium' });
    });
    try {
      const spawn = poseOf(link.newest!);
      const input = { ...createInputFrame(), ...FORWARD };
      const camera = { x: 0, y: 0, z: 0, w: 1 };
      for (let n = 1; n <= 60; n += 1) expect(link.send(input, camera, SIM_DT)).toBe(n);
      const snapshot = await link.snapshot();
      expect(snapshot.stepIndex).toBe(60);
      expect(snapshot.position).toEqual([...poseOf(link.newest!)]);
      expect(snapshot.position).not.toEqual([...spawn]);

      link.teleport(1, 2, 3);
      expect((await link.snapshot()).position).toEqual([1, 2, 3]);
    } finally {
      link.dispose();
    }
  });

  it('answers ERROR when the worker has no WASM module', async () => {
    const { port1, port2 } = new MessageChannel();
    (globalThis as SimThreadRealm).serveSimThread!(port2, null);
    let link!: SimThreadLink;
    const error = await new Promise<string>((resolve, reject) => {
      link = new SimThreadLink(port1 as unknown as SimThreadPort, { onReady: () => reject(new Error('ready')), onError: resolve });
      link.start({ mapId: 'meander', quality: 'medium' });
    });
    link.dispose();
    expect(error).toMatch(/watershed_native/);
  });
});
