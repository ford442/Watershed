/**
 * Verify river's page side (#611 B): a worker per run, terminated with its
 * answer; the result remembers the draft it ran on; a new run supersedes one
 * still going.
 */
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useVerifyRiver, type VerifyWorkerLike } from './useVerifyRiver';
import { createBlankRiver } from '../workshopTemplates';
import type { VerifyReply, VerifyRequest, VerifyResult } from './verifyTypes';

class FakeWorker implements VerifyWorkerLike {
  sent: VerifyRequest[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent<VerifyReply>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: VerifyRequest) {
    this.sent.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  reply(data: VerifyReply) {
    this.onmessage?.({ data } as MessageEvent<VerifyReply>);
  }
}

const RESULT: VerifyResult = {
  finished: true,
  stop: 'finished',
  timeSec: 75,
  finishSegment: 4,
  furthestSegment: 4,
  deaths: [],
  deathsBySegment: {},
  hazards: { activated: 0, hits: 0, survived: 0 },
  steps: 4500,
  wallMs: 800,
};

describe('useVerifyRiver', () => {
  it('posts the river and the WASM urls, and keeps the draft it ran on with the result', () => {
    const workers: FakeWorker[] = [];
    const { result } = renderHook(() => useVerifyRiver(() => workers[workers.push(new FakeWorker()) - 1] as FakeWorker));
    const validated = createBlankRiver();
    const draft = createBlankRiver();
    act(() => result.current.verify(validated, draft));
    expect(result.current.state).toEqual({ status: 'running', level: draft });
    const [w] = workers;
    expect(w?.sent[0]?.level).toBe(validated);
    expect(w?.sent[0]?.assets.wasm).toMatch(/watershed_native\.wasm/);
    act(() => w?.reply({ type: 'result', result: RESULT }));
    expect(result.current.state).toEqual({ status: 'done', level: draft, result: RESULT });
    expect(w?.terminated).toBe(true);
  });

  it('reports a failure, and a second run supersedes the first', () => {
    const workers: FakeWorker[] = [];
    const { result } = renderHook(() => useVerifyRiver(() => workers[workers.push(new FakeWorker()) - 1] as FakeWorker));
    const level = createBlankRiver();
    act(() => result.current.verify(level));
    act(() => result.current.verify(level));
    expect(workers[0]?.terminated).toBe(true);
    act(() => workers[0]?.reply({ type: 'result', result: RESULT }));
    expect(result.current.state.status).toBe('running');
    act(() => workers[1]?.reply({ type: 'error', error: 'watershed_native failed to load' }));
    expect(result.current.state).toEqual({ status: 'failed', level, error: 'watershed_native failed to load' });
  });
});
