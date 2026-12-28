/**
 * createSimWorkerProxy — main-thread side of the sim worker (#455).
 *
 * One worker per session, created on first use and never restarted: the
 * handshake either resolves READY within the WASM init deadline or rejects,
 * and a rejected session stays on the main-thread stepper (one backend per
 * session, never a hang). Nothing here blocks: frames are pushed to the grid
 * that owns them as they arrive, and `latestFrame()` reads the last header.
 */
import {
  raceWithDeadline,
  resolvePublicAsset,
  resolveWasmInitTimeoutMs,
  retryBudgetMs,
  takeNativeWasmBytes,
} from '../systems/water/wasmLoader';
import { wantsWasmTrapTest } from '../systems/water/wasmTrapMarker';
import type { SimFrame, SimFrameHeader } from './SimFrame';
import type { HeightfieldSummary } from '../rendering/gpuChores/heightfieldSummary';
import type { SegmentMeshSpec } from '../terrain/segmentMeshBuild';
import type {
  SimForceResult,
  SimGlbResult,
  SimTileResult,
  SimWorkerCommand,
  SimWorkerLike,
  SimWorkerResponse,
} from './simWorkerProtocol';
import { currentSearch } from '../config/queryFlags';
import { registerTraceWorker } from '../debug/trace/traceWorkers';

/** Slack over the in-worker WASM deadline for the worker script itself to load. */
const HANDSHAKE_SLACK_MS = 2000;

type FrameListener = (frame: SimFrame) => void;
type ForceListener = (result: SimForceResult) => void;

export class SimWorkerProxy {
  private readonly worker: SimWorkerLike;
  private readonly frameListeners = new Map<number, FrameListener>();
  private readonly fatalListeners = new Set<(error: string) => void>();
  private forceListener: ForceListener | null = null;
  private readonly choreRequests = new Map<number, (summary: HeightfieldSummary | null) => void>();
  private readonly tileRequests = new Map<number, (result: SimTileResult | null) => void>();
  private readonly glbRequests = new Map<number, (result: SimGlbResult | null) => void>();
  private nextGrid = 1;
  private nextForceSeq = 1;
  private nextChoreSeq = 1;
  private nextTileSeq = 1;
  private nextGlbSeq = 1;
  private latest: SimFrameHeader | null = null;
  private readyResolve: ((abi: number) => void) | null = null;
  private readyReject: ((error: Error) => void) | null = null;
  private failure: string | null = null;
  private abiVersion = 0;

  private readonly onMessage = (event: MessageEvent<SimWorkerResponse>) => {
    const response = event.data;
    switch (response.type) {
      case 'READY':
        this.abiVersion = response.abi;
        this.readyResolve?.(response.abi);
        this.readyResolve = null;
        this.readyReject = null;
        return;
      case 'FRAME': {
        const { buffer, ...header } = response.frame;
        this.latest = header;
        const listener = this.frameListeners.get(response.frame.gridId);
        if (listener) listener(response.frame);
        else this.returnFrame(buffer);
        return;
      }
      case 'FORCES': {
        const { type: _type, ...result } = response;
        this.forceListener?.(result);
        return;
      }
      case 'CHORES': {
        const resolve = this.choreRequests.get(response.seq);
        this.choreRequests.delete(response.seq);
        resolve?.(response.summary);
        return;
      }
      case 'TILE': {
        const { type: _type, ...result } = response;
        const resolve = this.tileRequests.get(result.seq);
        this.tileRequests.delete(result.seq);
        resolve?.(result);
        return;
      }
      case 'GLB': {
        const { type: _type, ...result } = response;
        const resolve = this.glbRequests.get(result.seq);
        this.glbRequests.delete(result.seq);
        resolve?.(result);
        return;
      }
      case 'ERROR':
        if (response.fatal) this.fail(response.error);
        else console.warn('[sim worker]', response.error);
        return;
    }
  };

  private readonly onError = (event: ErrorEvent) => {
    event.preventDefault?.();
    this.fail(event.message || 'sim worker script error');
  };

  private readonly onMessageError = () => {
    this.fail('sim worker sent a message that could not be deserialized');
  };

  /** The trace registration (#559 D): a recording hands the worker a trace port through it. */
  private readonly untrace: () => void;

  constructor(worker: SimWorkerLike, traceLabel = 'sim worker') {
    this.worker = worker;
    worker.addEventListener('message', this.onMessage);
    worker.addEventListener('error', this.onError);
    worker.addEventListener('messageerror', this.onMessageError);
    this.untrace = registerTraceWorker(traceLabel, (port) => this.post({ type: 'TRACE_CONNECT', port }, [port]));
  }

  /**
   * Handshake: resolves the worker module's ABI, rejects on error or deadline.
   * `wasmTimeoutMs` is the in-worker load deadline (sent in INIT); `timeoutMs`
   * bounds the whole handshake and must cover the worker's one retry.
   */
  ready(
    timeoutMs: number,
    wasmTimeoutMs = resolveWasmInitTimeoutMs(),
    trapTest = false,
    wasmBytes: ArrayBuffer | null = null,
  ): Promise<number> {
    if (this.failure) return Promise.reject(new Error(this.failure));
    const handshake = new Promise<number>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.post({
      type: 'INIT',
      assets: {
        glue: resolvePublicAsset('watershed_native.js'),
        wasm: resolvePublicAsset('watershed_native.wasm'),
      },
      timeoutMs: wasmTimeoutMs,
      trapTest,
      // Transferred, not copied (#554 B.4): the page's prefetch is the worker's now.
      ...(wasmBytes ? { wasmBytes } : {}),
    }, wasmBytes ? [wasmBytes] : []);
    return raceWithDeadline(
      handshake,
      timeoutMs,
      () => new Error(`sim worker did not report READY within ${timeoutMs}ms`),
    );
  }

  get abi(): number {
    return this.abiVersion;
  }

  /** Non-null once the worker has died; it never recovers. */
  get failed(): string | null {
    return this.failure;
  }

  /** Header of the last frame the worker published (any grid). Never blocks. */
  latestFrame(): SimFrameHeader | null {
    return this.latest;
  }

  allocateGridId(): number {
    return this.nextGrid++;
  }

  post(command: SimWorkerCommand, transfer: Transferable[] = []): void {
    if (this.failure) return;
    this.worker.postMessage(command, transfer);
  }

  returnFrame(buffer: ArrayBuffer): void {
    this.post({ type: 'RETURN_FRAME', buffer }, [buffer]);
  }

  onFrame(gridId: number, listener: FrameListener): () => void {
    this.frameListeners.set(gridId, listener);
    return () => {
      if (this.frameListeners.get(gridId) === listener) this.frameListeners.delete(gridId);
    };
  }

  /**
   * Water forces for `count` bodies (simForces.ts wire format), on grid
   * `gridId` at this origin. `samples` is transferred — do not touch it after —
   * and comes back as the result's `results`. Returns the request's seq, or
   * null once the worker has died.
   */
  requestForces(gridId: number, originX: number, originZ: number, samples: Float64Array, count: number): number | null {
    if (this.failure) return null;
    const seq = this.nextForceSeq++;
    this.post({ type: 'FORCES', seq, gridId, originX, originZ, count, samples }, [samples.buffer]);
    return seq;
  }

  /** The one consumer of force results (WaterForceSystem). */
  onForces(listener: ForceListener): () => void {
    this.forceListener = listener;
    return () => {
      if (this.forceListener === listener) this.forceListener = null;
    };
  }

  /**
   * The heightfield chore summary of grid `gridId`'s live field, computed on
   * the worker's module. Resolves null when that grid is not live or the
   * worker has died (now or before the answer lands).
   */
  requestChores(gridId: number, thumbWidth: number, thumbHeight: number): Promise<HeightfieldSummary | null> {
    if (this.failure) return Promise.resolve(null);
    const seq = this.nextChoreSeq++;
    return new Promise((resolve) => {
      this.choreRequests.set(seq, resolve);
      this.post({ type: 'CHORES', seq, gridId, thumbWidth, thumbHeight });
    });
  }

  /**
   * Build a segment's meshes on the worker (#487 B). Resolves null when the
   * worker has died (now or before the answer lands); a result whose `meshes`
   * is null means the build threw there. Either way the caller builds on the
   * main thread.
   */
  requestTile(spec: SegmentMeshSpec): Promise<SimTileResult | null> {
    if (this.failure) return Promise.resolve(null);
    const seq = this.nextTileSeq++;
    return new Promise((resolve) => {
      this.tileRequests.set(seq, resolve);
      this.post({ type: 'BUILD_TILE', seq, spec });
    });
  }

  /**
   * Parse a pack GLB on the worker (#597 B). `bytes` is transferred: pass a copy the
   * caller no longer needs. Resolves null when the worker has died (now or before the
   * answer lands); a result whose `parsed` is null means the parse threw there. Either
   * way the caller parses on the main thread.
   */
  requestParseGlb(bytes: ArrayBuffer, levels: number): Promise<SimGlbResult | null> {
    if (this.failure) return Promise.resolve(null);
    const seq = this.nextGlbSeq++;
    return new Promise((resolve) => {
      this.glbRequests.set(seq, resolve);
      this.post({ type: 'PARSE_GLB', seq, bytes, levels }, [bytes]);
    });
  }

  /** Hand the worker its end of the Rapier worker's hull link (hullLinkProtocol.ts). */
  connectPhysics(port: MessagePort): void {
    this.post({ type: 'CONNECT_PHYSICS', port }, [port]);
  }

  /**
   * Hand the worker its end of the river voice's frame channel; the other end is
   * the AudioWorklet's (riverVoiceWorklet.ts). VoiceFrames then go worker → audio
   * thread with no stop on this one.
   */
  connectVoice(port: MessagePort): void {
    this.post({ type: 'CONNECT_VOICE', port }, [port]);
  }

  disconnectVoice(): void {
    this.post({ type: 'DISCONNECT_VOICE' });
  }

  onFatal(listener: (error: string) => void): () => void {
    this.fatalListeners.add(listener);
    return () => {
      this.fatalListeners.delete(listener);
    };
  }

  dispose(): void {
    this.worker.removeEventListener('message', this.onMessage);
    this.worker.removeEventListener('error', this.onError);
    this.worker.removeEventListener('messageerror', this.onMessageError);
    this.frameListeners.clear();
    this.fatalListeners.clear();
    this.forceListener = null;
    this.settlePending();
    this.untrace();
    this.worker.terminate?.();
  }

  private settlePending(): void {
    for (const resolve of this.choreRequests.values()) resolve(null);
    this.choreRequests.clear();
    for (const resolve of this.tileRequests.values()) resolve(null);
    this.tileRequests.clear();
    for (const resolve of this.glbRequests.values()) resolve(null);
    this.glbRequests.clear();
  }

  private fail(error: string): void {
    if (this.failure) return;
    this.failure = error;
    this.readyReject?.(new Error(error));
    this.readyResolve = null;
    this.readyReject = null;
    console.error('[sim worker] fatal:', error);
    this.settlePending();
    for (const listener of this.fatalListeners) listener(error);
    this.untrace();
    this.worker.terminate?.();
  }
}

export type SimWorkerFactory = () => SimWorkerLike;

const defaultFactory: SimWorkerFactory = () =>
  new Worker(new URL('./simWorker.ts', import.meta.url), { type: 'module' }) as unknown as SimWorkerLike;

/**
 * Start a sim worker and shake hands with it: READY, or a rejection with the worker gone.
 * `wasmBytes` is the page's prefetched module, when the caller owns it.
 */
async function openProxy(
  factory: SimWorkerFactory,
  traceLabel: string,
  prefetched: ((wasmTimeoutMs: number) => Promise<ArrayBuffer | null>) | null,
): Promise<SimWorkerProxy> {
  const proxy = new SimWorkerProxy(factory(), traceLabel);
  const search = currentSearch();
  const wasmTimeoutMs = resolveWasmInitTimeoutMs(search);
  try {
    const wasmBytes = prefetched ? await prefetched(wasmTimeoutMs) : null;
    await proxy.ready(
      retryBudgetMs(wasmTimeoutMs) + HANDSHAKE_SLACK_MS,
      wasmTimeoutMs,
      prefetched !== null && wantsWasmTrapTest(search),
      wasmBytes,
    );
  } catch (error) {
    proxy.dispose();
    throw error;
  }
  return proxy;
}

/**
 * A sim worker of the caller's own (#658 B): its own module, grid and router, so a second run
 * on the page (the Workshop's live preview) never touches the played run's. The caller disposes
 * it, which terminates the worker. It fetches the module itself: the boot's prefetched bytes
 * belong to the session's worker.
 */
export function openSimWorkerProxy(
  traceLabel: string,
  factory: SimWorkerFactory = defaultFactory,
): Promise<SimWorkerProxy> {
  return openProxy(factory, traceLabel, null);
}

// run-state: session — the page's sim worker
let proxyPromise: Promise<SimWorkerProxy> | null = null;
// run-state: session — the page's sim worker
let readyProxy: SimWorkerProxy | null = null;

/**
 * The session's sim worker, READY. Rejects — and keeps rejecting, so a quality
 * change cannot retry into a half-dead worker — when `Worker` construction
 * throws, the module fails to load, or the handshake misses its deadline.
 */
export function getSimWorkerProxy(factory: SimWorkerFactory = defaultFactory): Promise<SimWorkerProxy> {
  if (!proxyPromise) {
    proxyPromise = (async () => {
      // The page's boot fetch of the wasm (#554 B.4), handed over in INIT.
      const proxy = await openProxy(factory, 'sim worker', takeNativeWasmBytes);
      readyProxy = proxy;
      return proxy;
    })();
  }
  return proxyPromise;
}

/** The session's sim worker if its handshake already succeeded and it is alive; never starts one. */
export function peekSimWorkerProxy(): SimWorkerProxy | null {
  return readyProxy && !readyProxy.failed ? readyProxy : null;
}

/**
 * The session's sim worker once a handshake already in flight settles; never starts one (#640).
 * Null when none was started (`?simWorker=0`, a backend with no worker), when it failed, or when
 * the worker has died since. For work with a main-thread fallback that would rather wait for
 * the worker than take that fallback because it asked a few frames before READY (a pack parse).
 */
export function joinSimWorkerProxy(): Promise<SimWorkerProxy | null> {
  if (!proxyPromise) return Promise.resolve(null);
  return proxyPromise.then(
    (proxy) => (proxy.failed ? null : proxy),
    () => null,
  );
}

/** Test seam. */
export function resetSimWorkerProxyForTests(): void {
  proxyPromise = null;
  readyProxy = null;
}
