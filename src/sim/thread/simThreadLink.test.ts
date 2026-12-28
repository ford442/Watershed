import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInputFrame, InputButton } from '../../input/InputFrame';
import { SIM_DT } from '../core/SimCore';
import { RunStepField as I } from '../../systems/runRecord/runStepLog';
import { SimThreadLink, type SimThreadPort } from './simThreadLink';
import { SIM_THREAD_ROW, SimThreadField as F, type SimThreadCommand, type SimThreadReply } from './simThreadProtocol';

const CAMERA = { x: 0, y: 0, z: 0, w: 1 };
/** Rows the link keeps in circulation once READY has added its own. */
const IN_FLIGHT = 4;

/** The sim's end, answering only when told to. */
class FakeSim implements SimThreadPort {
  onmessage: SimThreadPort['onmessage'] = null;
  sent: SimThreadCommand[] = [];
  closed = false;
  postMessage(message: SimThreadCommand): void {
    this.sent.push(message);
  }
  close(): void {
    this.closed = true;
  }
  reply(data: SimThreadReply): void {
    this.onmessage?.({ data } as MessageEvent<SimThreadReply>);
  }
  get rows(): Float64Array[] {
    return this.sent.flatMap((m) => (m.type === 'STEP' ? [m.row] : []));
  }
  /** Answer the `n`th row sent (from 1). */
  answer(n: number): Float64Array {
    const row = this.rows[n - 1]!;
    this.reply({ type: 'FRAME', row });
    return row;
  }
}

describe('SimThreadLink', () => {
  let sim: FakeSim;
  const events = { onReady: vi.fn(), onError: vi.fn() };
  const open = (lossless = false) => new SimThreadLink(sim, events, lossless);
  const held = (buttons: number) => ({ ...createInputFrame(), moveY: 1, buttons });

  beforeEach(() => {
    sim = new FakeSim();
    vi.clearAllMocks();
  });

  it('hands over the spawn pose, then the newest answer, and reuses the rows', () => {
    const link = open();
    const spawn = new Float64Array(SIM_THREAD_ROW);
    sim.reply({ type: 'READY', row: spawn });
    expect(events.onReady).toHaveBeenCalledOnce();
    expect(link.newest).toBe(spawn);

    const seen = new Set<Float64Array>([spawn]);
    for (let n = 1; n <= 50; n += 1) {
      expect(link.send(held(0), CAMERA, SIM_DT)).toBe(n);
      const answered = sim.answer(n);
      expect(link.newest).toBe(answered);
      seen.add(link.newest!);
    }
    expect(seen.size).toBeLessThanOrEqual(IN_FLIGHT + 1);
    expect(link.folded).toBe(0);
  });

  it('sends the input, the camera and the running clock', () => {
    const link = open();
    link.send(held(InputButton.SPRINT), { x: 0.1, y: 0.2, z: 0.3, w: 0.9 }, SIM_DT);
    link.send(held(0), CAMERA, SIM_DT / 2);
    const [first, second] = sim.rows;
    expect([I.MOVE_Y, I.BUTTONS, I.QX, I.QY, I.QZ, I.QW].map((f) => first![f])).toEqual([1, InputButton.SPRINT, 0.1, 0.2, 0.3, 0.9]);
    expect([second![F.SEQ], second![F.DT], second![F.CLOCK]]).toEqual([2, SIM_DT / 2, SIM_DT + SIM_DT / 2]);
    expect(link.clock).toBe(second![F.CLOCK]);
  });

  it('folds frames into the next send while the sim is behind, losing no time and no press', () => {
    const link = open();
    for (let n = 1; n <= IN_FLIGHT; n += 1) link.send(held(0), CAMERA, SIM_DT);
    expect(link.send(held(InputButton.JUMP), CAMERA, SIM_DT)).toBe(0);
    expect(link.send(held(InputButton.SPRINT), CAMERA, SIM_DT)).toBe(0);
    expect(link.folded).toBe(2);
    expect(sim.rows).toHaveLength(IN_FLIGHT);

    // The first answer is kept for drawing; the second frees its row.
    sim.answer(1);
    sim.answer(2);
    const seq = link.send(held(0), CAMERA, SIM_DT);
    expect(seq).toBe(IN_FLIGHT + 1);
    const caughtUp = sim.rows.at(-1)!;
    expect(caughtUp[I.BUTTONS]).toBe(InputButton.JUMP | InputButton.SPRINT);
    expect(caughtUp[F.DT]).toBeCloseTo(3 * SIM_DT, 12);

    // Once: the send after it is an ordinary one.
    sim.answer(3);
    link.send(held(0), CAMERA, SIM_DT);
    expect(sim.rows.at(-1)![I.BUTTONS]).toBe(0);
    expect(sim.rows.at(-1)![F.DT]).toBe(SIM_DT);
  });

  it('never folds a scripted run', () => {
    const link = open(true);
    for (let n = 1; n <= 60; n += 1) expect(link.send(held(0), CAMERA, SIM_DT)).toBe(n);
    expect(link.folded).toBe(0);
  });

  it('draws nothing from before a teleport', () => {
    const link = open();
    link.send(held(0), CAMERA, SIM_DT);
    link.teleport(1, 2, 3);
    expect(sim.sent.at(-1)).toEqual({ type: 'TELEPORT', x: 1, y: 2, z: 3 });
    expect(link.newest).toBeNull();
    sim.answer(1);
    expect(link.newest).toBeNull();
    link.send(held(0), CAMERA, SIM_DT);
    expect(link.newest).toBeNull();
    sim.answer(2);
    expect(link.newest).toBe(sim.rows[1]);
  });

  it('matches snapshots to their requests, and passes errors on', async () => {
    const link = open();
    const both = Promise.all([link.snapshot(), link.snapshot()]);
    const snapshot = (stepIndex: number) => ({ stepIndex, splits: [], checksums: [], position: [0, 0, 0] as [number, number, number] });
    sim.reply({ type: 'SNAPSHOT', id: 2, snapshot: snapshot(2) });
    sim.reply({ type: 'SNAPSHOT', id: 1, snapshot: snapshot(1) });
    expect((await both).map((s) => s.stepIndex)).toEqual([1, 2]);
    sim.reply({ type: 'ERROR', error: 'boom' });
    expect(events.onError).toHaveBeenCalledWith('boom');
  });

  it('closes the run it opened', () => {
    const link = open();
    link.start({ mapId: 'meander', quality: 'low' });
    link.dispose();
    expect(sim.sent.map((m) => m.type)).toEqual(['START', 'CLOSE']);
    expect(sim.closed).toBe(true);
    expect(sim.onmessage).toBeNull();
  });
});
