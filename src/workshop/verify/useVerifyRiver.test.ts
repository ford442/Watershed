/**
 * Verify river's page side (#611 B, #658 C): it follows the draft, one worker per run, terminated
 * with its answer or by the next edit; a result is a river's, by content hash.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUserRiver } from '../../systems/map/userRiverSession';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { VERIFY_QUIET_MS, greenVerify, resetVerifiedForTests, useVerifyRiver, type VerifyWorkerLike } from './useVerifyRiver';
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
  trace: { legs: [[[0, 0, 0, 1], [0, 0.5, 0, 1]]], deaths: [], end: [0, 0.5, 0, 1] },
  hazards: { activated: 0, hits: 0, survived: 0 },
  steps: 4500,
  wallMs: 800,
};

const setup = () => {
  const workers: FakeWorker[] = [];
  const make = () => workers[workers.push(new FakeWorker()) - 1] as FakeWorker;
  const validate = (level: LevelData) => (level.segments.length > 0 ? createUserRiver('draft', level) : null);
  const hook = renderHook(({ level }) => useVerifyRiver(level, validate, make), {
    initialProps: { level: null as LevelData | null },
  });
  const edit = (level: LevelData | null) => hook.rerender({ level });
  const settle = () => act(() => void vi.advanceTimersByTime(VERIFY_QUIET_MS));
  return { workers, edit, settle, now: () => hook.result.current, unmount: hook.unmount };
};

const named = (name: string): LevelData => {
  const level = createBlankRiver();
  return { ...level, metadata: { ...level.metadata, name } };
};

beforeEach(() => {
  vi.useFakeTimers();
  resetVerifiedForTests();
});
afterEach(() => vi.useRealTimers());

describe('useVerifyRiver', () => {
  it('runs by itself once an edit settles, and answers for that river only', () => {
    const { workers, edit, settle, now } = setup();
    const a = named('A');
    edit(a);
    expect(workers).toHaveLength(0);
    settle();
    expect(workers[0]?.sent[0]?.level).toBe(a);
    expect(workers[0]?.sent[0]?.assets.wasm).toMatch(/watershed_native\.wasm/);
    expect(now().state.status).toBe('running');
    act(() => workers[0]?.reply({ type: 'result', result: RESULT }));
    expect(workers[0]?.terminated).toBe(true);
    expect(greenVerify(now().state, a)?.hash).toBe(createUserRiver('x', a).hash);

    // Edited: not green from the first moment, though the old marks stay up (stale).
    const b = named('B');
    edit(b);
    expect(greenVerify(now().state, b)).toBeNull();
    expect(now().last?.level).toBe(a);
  });

  it('an edit cancels the run it made stale; its late answer is nobody\'s', () => {
    const { workers, edit, settle, now } = setup();
    edit(named('A'));
    settle();
    const b = named('B');
    edit(b);
    expect(workers[0]?.terminated).toBe(true);
    act(() => workers[0]?.reply({ type: 'result', result: RESULT }));
    expect(now().last).toBeNull();
    settle();
    expect(workers).toHaveLength(2);
    expect(now().state).toMatchObject({ status: 'running', level: b });
  });

  it('the button runs it at once, and the timer does not run it again', () => {
    const { workers, edit, settle, now } = setup();
    const a = named('A');
    edit(a);
    act(() => now().verify(a));
    expect(workers).toHaveLength(1);
    settle();
    expect(workers).toHaveLength(1);
    expect(workers[0]?.terminated).toBe(false);
  });

  it('a burst of edits is one run', () => {
    const { workers, edit, settle } = setup();
    for (const n of ['A', 'B', 'C', 'D']) {
      edit(named(n));
      act(() => void vi.advanceTimersByTime(VERIFY_QUIET_MS / 2));
    }
    settle();
    expect(workers).toHaveLength(1);
  });

  it('undo back to a verified river answers without a run', () => {
    const { workers, edit, settle, now } = setup();
    const a = named('A');
    edit(a);
    settle();
    act(() => workers[0]?.reply({ type: 'result', result: RESULT }));
    edit(named('B'));
    edit(a);
    settle();
    expect(workers).toHaveLength(1);
    expect(greenVerify(now().state, a)).not.toBeNull();
  });

  it('red is not green: an unfinished run, a failed worker, a river that does not validate', () => {
    const { workers, edit, settle, now } = setup();
    const a = named('A');
    edit(a);
    settle();
    act(() => workers[0]?.reply({ type: 'result', result: { ...RESULT, finished: false, stop: 'stalled', timeSec: null } }));
    expect(now().state.status).toBe('done');
    expect(greenVerify(now().state, a)).toBeNull();

    const b = named('B');
    edit(b);
    settle();
    act(() => workers[1]?.reply({ type: 'error', error: 'watershed_native failed to load' }));
    expect(now().state).toMatchObject({ status: 'failed', error: 'watershed_native failed to load' });
    expect(greenVerify(now().state, b)).toBeNull();

    edit({ ...named('C'), segments: [] });
    settle();
    expect(workers).toHaveLength(2);
    expect(now().state.status).toBe('idle');
  });

  it('leaving the Workshop stops the run', () => {
    const { workers, edit, settle, unmount } = setup();
    edit(named('A'));
    settle();
    unmount();
    expect(workers[0]?.terminated).toBe(true);
  });
});
