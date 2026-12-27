/**
 * simWorkerCore — heightfield chores in the sim worker (one module per
 * session). The stub module emulates the kernels' shape; bit parity against
 * the real binary is simWorker.integration.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { stubNativeModule as stubModule } from '../testing/stubNativeModule';
import { createSimWorkerCore } from './simWorkerCore';
import type { SimWorkerResponse } from './simWorkerProtocol';

function core() {
  const { mod, order } = stubModule();
  const out: { response: SimWorkerResponse; transfer?: Transferable[] | undefined }[] = [];
  const c = createSimWorkerCore(mod, (response, transfer) => out.push({ response, transfer }));
  return { mod, order, out, c };
}

describe('simWorkerCore chores', () => {
  it('summarizes the live grid\'s h in place: reduce → histogram → downsample → blur', () => {
    const { order, out, c } = core();
    c.handle({ type: 'CONFIGURE', gridId: 1, width: 8, height: 4, dx: 0.5 });
    c.handle({ type: 'CHORES', seq: 5, gridId: 1, thumbWidth: 4, thumbHeight: 2 });
    const last = out[out.length - 1];
    expect(last.response.type).toBe('CHORES');
    if (last.response.type !== 'CHORES') return;
    expect(last.response.seq).toBe(5);
    const summary = last.response.summary!;
    expect(summary.histogram[3]).toBe(42);
    expect(summary.thumb).toMatchObject({ width: 4, height: 2 });
    expect([...summary.thumb.values]).toEqual(new Array(8).fill(3));
    expect(last.transfer).toEqual([summary.histogram.buffer, summary.thumb.values.buffer]);
    // The field is read on the heap where it lives: one pointer, no copy-in.
    const [reduce, histogram, downsample, blur] = order;
    expect(reduce).toMatch(/^reduce@\d+$/);
    expect(histogram).toBe(reduce.replace('reduce', 'histogram'));
    expect(downsample).toBe(reduce.replace('reduce', 'downsample'));
    expect(blur).toBe('blur');
  });

  it('answers null for a grid that is not live', () => {
    const { mod, out, c } = core();
    c.handle({ type: 'CONFIGURE', gridId: 2, width: 8, height: 4, dx: 0.5 });
    c.handle({ type: 'CHORES', seq: 1, gridId: 1, thumbWidth: 4, thumbHeight: 2 });
    expect(out[out.length - 1].response).toEqual({ type: 'CHORES', seq: 1, summary: null });
    expect(mod.reduceF32Grid).not.toHaveBeenCalled();
  });
});
