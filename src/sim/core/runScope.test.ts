import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activeRun,
  createRun,
  defineRunState,
  disposeRun,
  enterRun,
  freshRun,
  getBrowserRun,
  getRunStateNames,
  withRun,
} from './runScope';
import { createRunContext, disposeRunContext, getBrowserRunContext, runContextOf } from './RunContext';

const released: number[] = [];
const counter = defineRunState(
  'test-counter',
  (run) => ({ n: 0, made: run.id }),
  (value) => void released.push(value.made),
);

afterEach(() => {
  enterRun(getBrowserRun());
  released.length = 0;
});

describe('runScope (#593 B)', () => {
  it('gives each run its own value, made on first read', () => {
    const a = createRun('a');
    const b = createRun('b');
    counter(a).n += 1;
    counter(a).n += 1;
    expect(counter(a).n).toBe(2);
    expect(counter(b).n).toBe(0);
    expect(counter.peek(createRun('c'))).toBeUndefined();
    expect(getRunStateNames()).toContain('test-counter');
  });

  it('resolves the active run: the browser run by default, the entered one inside withRun', () => {
    expect(activeRun()).toBe(getBrowserRun());
    const run = createRun('inside');
    withRun(run, () => {
      expect(activeRun()).toBe(run);
      counter().n = 7;
    });
    expect(activeRun()).toBe(getBrowserRun());
    expect(counter(run).n).toBe(7);
    expect(counter().n).toBe(0);
  });

  it('restores the previous run after withRun throws', () => {
    const run = createRun('throws');
    expect(() => withRun(run, () => {
      throw new Error('boom');
    })).toThrow('boom');
    expect(activeRun()).toBe(getBrowserRun());
  });

  it('drops a run: its slots are disposed, it is no longer active, and reading it throws', () => {
    const run = createRun('dropped');
    enterRun(run);
    counter().n = 3;
    disposeRun(run);
    expect(released).toEqual([run.id]);
    expect(run.disposed).toBe(true);
    expect(activeRun()).not.toBe(run);
    expect(() => counter(run)).toThrow(/disposed/);
    expect(() => enterRun(run)).toThrow(/disposed/);
  });

  it('freshRun drops the active run and enters an empty one (what a *ForTests reset was)', () => {
    const first = freshRun();
    counter().n = 5;
    const second = freshRun();
    expect(first.disposed).toBe(true);
    expect(activeRun()).toBe(second);
    expect(counter().n).toBe(0);
  });
});

describe('RunContext (#593 B.1)', () => {
  it('holds a run\'s own core, bus and hub', () => {
    const a = createRunContext('a');
    const b = createRunContext('b');
    expect(a.sim).not.toBe(b.sim);
    expect(a.events).not.toBe(b.events);
    expect(a.input).not.toBe(b.input);
    expect(a.sim.ctx.run).toBe(a.run);
    expect(runContextOf(a.run).sim).toBe(a.sim);
    expect(getBrowserRunContext().run).toBe(getBrowserRun());
    // A listener on one run's bus never hears the other's.
    const heard = vi.fn();
    a.events.on('vehicle-dodge', heard);
    b.events.emit('vehicle-dodge', undefined);
    expect(heard).not.toHaveBeenCalled();
    a.events.emit('vehicle-dodge', undefined);
    expect(heard).toHaveBeenCalledTimes(1);
    disposeRunContext(a);
    disposeRunContext(b);
    expect(a.run.disposed && b.run.disposed).toBe(true);
  });

  it('tells a registered system its run', () => {
    const ctx = createRunContext('attach');
    const attach = vi.fn();
    ctx.sim.register({ id: 'probe', order: 1, step: () => undefined, attach });
    expect(attach).toHaveBeenCalledWith(ctx.run);
    disposeRunContext(ctx);
  });
});
