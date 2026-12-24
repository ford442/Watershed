import { startRaftWorkerSession, type RaftSessionProxy } from './raftWorkerSession';
import type { LevelChange, LevelPhysicsWorld } from '../../physics/levelWorld/LevelPhysicsWorld';
import { packPlan, readPlan } from '../../physics/levelWorld/planFormat';
import type { RapierWorkerInitPayload, WorkerRaftState } from '../../physics/rapierWorkerProtocol';
import { RapierWorkerProxy } from '../../physics/RapierWorkerProxy';
import { LoopbackRapierWorker } from '../../physics/__tests__/loopbackRapierWorker';

const STATE: WorkerRaftState = {
  position: [0, -6, -12],
  rotation: [0, 0, 0, 1],
  velocity: [0, 0, 0],
  angularVelocity: [0, 0, 0],
};

/** The slice of the level a session reads: one segment that may already be live. */
function fakeLevel(live: boolean) {
  const plan = readPlan(packPlan(0, { friction: 1, restitution: 0, vertices: null, indices: null }, 0, []))!;
  const add: LevelChange = { type: 'add', plan, floor: null };
  const listeners = new Set<(change: LevelChange) => void>();
  let present = live;
  const level = {
    subscribe(listener: (change: LevelChange) => void) {
      if (present) listener(add);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as LevelPhysicsWorld;
  return {
    level,
    /** Segment 0 goes live. */
    enter() {
      present = true;
      listeners.forEach((listener) => listener(add));
    },
  };
}

/** A proxy whose INIT resolves only when the test says so. */
class FakeProxy implements RaftSessionProxy {
  disposed = 0;
  initPayload: RapierWorkerInitPayload | undefined;
  added: unknown[] = [];
  private resolveInit: ((s: WorkerRaftState) => void) | null = null;
  private rejectInit: ((e: Error) => void) | null = null;

  init(payload?: RapierWorkerInitPayload) {
    this.initPayload = payload;
    return new Promise<WorkerRaftState>((resolve, reject) => {
      this.resolveInit = resolve;
      this.rejectInit = reject;
    });
  }
  finishInit() {
    this.resolveInit?.(STATE);
  }
  failInit() {
    this.rejectInit?.(new Error('wasm blew up'));
  }
  applyLevelChange = vi.fn(async (change: unknown) => {
    if (this.disposed) throw new Error('Rapier worker disposed');
    this.added.push(change);
  });
  applyImpulse = vi.fn(async () => {});
  connectSim = vi.fn(async () => {});
  dispose() {
    this.disposed += 1;
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

function start(proxy: FakeProxy, level = fakeLevel(true).level) {
  const unlink = vi.fn();
  const linkSim = vi.fn(() => unlink);
  const onReady = vi.fn();
  const onFallback = vi.fn();
  const session = startRaftWorkerSession({
    createProxy: () => proxy,
    level,
    raft: { mass: 150 },
    getRaftPosition: () => [1, -5, -30],
    linkSim,
    onReady,
    onFallback,
  });
  return { session, linkSim, unlink, onReady, onFallback };
}

describe('raft worker session (#465 C2/C3)', () => {
  it('waits for a live segment, inits at the current pose, mirrors the level, then links', async () => {
    const proxy = new FakeProxy();
    const { level, enter } = fakeLevel(false);
    const { linkSim, onReady } = start(proxy, level);
    await flush();
    expect(proxy.initPayload).toBeUndefined(); // no ground yet → no worker world

    enter();
    await flush();
    expect(proxy.initPayload?.raft?.position).toEqual([1, -5, -30]);

    proxy.finishInit();
    await flush();
    expect(proxy.added).toHaveLength(1);
    expect(onReady).toHaveBeenCalledWith(proxy, STATE);
    expect(linkSim).toHaveBeenCalledWith(proxy);
  });

  it('an INIT that resolves after stop never links, never reports ready, and disposes once', async () => {
    const proxy = new FakeProxy();
    const { session, linkSim, onReady, onFallback } = start(proxy);
    await flush();

    session.stop();
    proxy.finishInit();
    await flush();

    expect(linkSim).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
    expect(onFallback).not.toHaveBeenCalled();
    expect(proxy.disposed).toBe(1);
    session.stop();
    expect(proxy.disposed).toBe(1);
  });

  it('a stale session (worker toggle) never disposes the next session\'s proxy', async () => {
    const first = new FakeProxy();
    const second = new FakeProxy();
    const a = start(first);
    await flush();
    a.session.stop();

    const b = start(second);
    await flush();
    first.failInit(); // the old INIT fails late
    second.finishInit();
    await flush();

    expect(second.disposed).toBe(0);
    expect(b.onReady).toHaveBeenCalledWith(second, STATE);
    expect(a.onFallback).not.toHaveBeenCalled();
    expect(first.disposed).toBe(1);
  });

  it('stop after ready unlinks the sim and disposes', async () => {
    const proxy = new FakeProxy();
    const { session, unlink } = start(proxy);
    await flush();
    proxy.finishInit();
    await flush();

    session.stop();
    expect(unlink).toHaveBeenCalledTimes(1);
    expect(proxy.disposed).toBe(1);
  });

  it('a failed INIT falls back once and disposes its own proxy', async () => {
    const proxy = new FakeProxy();
    const { session, onFallback, linkSim } = start(proxy);
    await flush();
    proxy.failInit();
    await flush();

    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(linkSim).not.toHaveBeenCalled();
    expect(proxy.disposed).toBe(1);
    session.stop();
    expect(proxy.disposed).toBe(1);
  });

  describe('with the real proxy: the worker chunk never arrives (#466 audit C)', () => {
    const startReal = (worker: LoopbackRapierWorker, initTimeoutMs: number) => {
      const onReady = vi.fn();
      const onFallback = vi.fn();
      startRaftWorkerSession({
        createProxy: () => new RapierWorkerProxy(worker, { initTimeoutMs }),
        level: fakeLevel(true).level,
        raft: { mass: 150 },
        getRaftPosition: () => [0, -5, -10],
        linkSim: () => () => {},
        onReady,
        onFallback,
      });
      return { onReady, onFallback };
    };

    it('a 404 on the worker chunk reaches onFallback, not a raft that is never ready', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const worker = new LoopbackRapierWorker();
      worker.silent = true;
      const { onReady, onFallback } = startReal(worker, 60_000);
      await flush();
      worker.emitError('Failed to load module script: rapier.worker-abc123.js (404)');
      await flush();
      expect(onReady).not.toHaveBeenCalled();
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(onFallback.mock.calls[0][0]).toMatchObject({ kind: 'script-error' });
    });

    it('a worker that never answers INIT falls back at the deadline', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.useFakeTimers();
      try {
        const worker = new LoopbackRapierWorker();
        worker.silent = true;
        const { onFallback } = startReal(worker, 2_000);
        await vi.advanceTimersByTimeAsync(1_999);
        expect(onFallback).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(onFallback).toHaveBeenCalledTimes(1);
        expect(onFallback.mock.calls[0][0]).toMatchObject({ kind: 'init-timeout' });
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
