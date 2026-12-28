/**
 * createSimWorkerProxy — the handshake can fail every way a worker can, and
 * none of them hangs the boot (#455). No binary needed: the worker is a stub.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SimWorkerProxy, getSimWorkerProxy, joinSimWorkerProxy, resetSimWorkerProxyForTests } from './createSimWorkerProxy';
import { __resetNativeWasmPrefetchForTests, startNativeWasmPrefetch } from '../systems/water/wasmLoader';
import type { SimWorkerCommand, SimWorkerLike, SimWorkerResponse } from './simWorkerProtocol';

type Listener = (event: { data?: SimWorkerResponse; message?: string; preventDefault?: () => void }) => void;

function stubWorker(onPost: (command: SimWorkerCommand, reply: (r: SimWorkerResponse) => void) => void = () => {}) {
  const listeners = { message: new Set<Listener>(), error: new Set<Listener>(), messageerror: new Set<Listener>() };
  const posted: { command: SimWorkerCommand; transfer: Transferable[] }[] = [];
  const reply = (data: SimWorkerResponse) => {
    queueMicrotask(() => listeners.message.forEach((l) => l({ data })));
  };
  const worker = {
    postMessage: vi.fn((command: SimWorkerCommand, transfer: Transferable[] = []) => {
      posted.push({ command, transfer });
      onPost(command, reply);
    }),
    terminate: vi.fn(),
    addEventListener: (type: 'message' | 'error' | 'messageerror', l: Listener) => listeners[type].add(l),
    removeEventListener: (type: 'message' | 'error' | 'messageerror', l: Listener) => listeners[type].delete(l),
  };
  const scriptError = (message: string) => listeners.error.forEach((l) => l({ message, preventDefault: () => {} }));
  const messageError = () => listeners.messageerror.forEach((l) => l({}));
  return { worker: worker as unknown as SimWorkerLike & typeof worker, posted, reply, scriptError, messageError };
}

afterEach(() => {
  resetSimWorkerProxyForTests();
  __resetNativeWasmPrefetchForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('getSimWorkerProxy', () => {
  it('resolves once the worker reports READY', async () => {
    const { worker } = stubWorker((c, reply) => {
      if (c.type === 'INIT') reply({ type: 'READY', abi: 11 });
    });
    const proxy = await getSimWorkerProxy(() => worker);
    expect(proxy.abi).toBe(11);
    expect(proxy.failed).toBeNull();
  });

  it('transfers the page\'s prefetched wasm in INIT, so the worker does not fetch it again (#554 B.4)', async () => {
    const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes.slice().buffer })));
    startNativeWasmPrefetch();
    const stub = stubWorker((c, reply) => {
      if (c.type === 'INIT') reply({ type: 'READY', abi: 11 });
    });
    await getSimWorkerProxy(() => stub.worker);
    const init = stub.posted[0]!;
    expect(init.command.type).toBe('INIT');
    const sent = init.command.type === 'INIT' ? init.command.wasmBytes : undefined;
    expect(sent && new Uint8Array(sent)).toEqual(bytes);
    expect(init.transfer).toEqual([sent]);
  });

  it('sends INIT without bytes when there was no prefetch (the worker fetches)', async () => {
    const stub = stubWorker((c, reply) => {
      if (c.type === 'INIT') reply({ type: 'READY', abi: 11 });
    });
    await getSimWorkerProxy(() => stub.worker);
    const init = stub.posted[0]!;
    expect(init.command.type === 'INIT' && 'wasmBytes' in init.command).toBe(false);
    expect(init.transfer).toEqual([]);
  });

  it('rejects when Worker construction throws, and keeps rejecting (no retry into a second worker)', async () => {
    const factory = vi.fn(() => {
      throw new Error('Worker is not a constructor');
    });
    await expect(getSimWorkerProxy(factory)).rejects.toThrow('Worker is not a constructor');
    await expect(getSimWorkerProxy(factory)).rejects.toThrow('Worker is not a constructor');
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('rejects and terminates when the module fails to load in the worker', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { worker } = stubWorker((c, reply) => {
      if (c.type === 'INIT') reply({ type: 'ERROR', error: 'watershed_native failed to load', fatal: true });
    });
    await expect(getSimWorkerProxy(() => worker)).rejects.toThrow('watershed_native failed to load');
    expect(worker.terminate).toHaveBeenCalled();
  });

  it('rejects on a worker script error (404, syntax) instead of waiting', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = stubWorker();
    const pending = getSimWorkerProxy(() => stub.worker);
    stub.scriptError('Failed to fetch simWorker.js');
    await expect(pending).rejects.toThrow('Failed to fetch simWorker.js');
  });

  it('rejects on a message that cannot be deserialized', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = stubWorker();
    const pending = getSimWorkerProxy(() => stub.worker);
    stub.messageError();
    await expect(pending).rejects.toThrow('could not be deserialized');
    expect(stub.worker.terminate).toHaveBeenCalled();
  });

  it('rejects at the deadline when the worker never answers', async () => {
    vi.useFakeTimers();
    const proxy = new SimWorkerProxy(stubWorker().worker);
    const pending = proxy.ready(500);
    const assertion = expect(pending).rejects.toThrow('did not report READY within 500ms');
    await vi.advanceTimersByTimeAsync(501);
    await assertion;
  });
});

describe('SimWorkerProxy frames', () => {
  it('hands a frame for a grid nobody owns straight back to the worker', async () => {
    const stub = stubWorker();
    const proxy = new SimWorkerProxy(stub.worker);
    const buffer = new ArrayBuffer(64);
    stub.reply({
      type: 'FRAME',
      frame: { gridId: 99, frameIndex: 1, epoch: 0, width: 2, height: 2, computeMicros: 5, backend: 'wasm-worker', inflow: null, bed: true, shortfall: 0, buffer },
    });
    await Promise.resolve();
    expect(proxy.latestFrame()).toMatchObject({ gridId: 99, frameIndex: 1, computeMicros: 5 });
    const returned = stub.posted.find((p) => p.command.type === 'RETURN_FRAME');
    expect(returned?.transfer).toEqual([buffer]);
  });

  it('tells fatal listeners once and stops posting after the worker dies', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = stubWorker();
    const proxy = new SimWorkerProxy(stub.worker);
    const onFatal = vi.fn();
    proxy.onFatal(onFatal);
    stub.reply({ type: 'ERROR', error: 'RuntimeError: unreachable', fatal: true });
    stub.reply({ type: 'ERROR', error: 'again', fatal: true });
    await Promise.resolve();
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(proxy.failed).toBe('RuntimeError: unreachable');
    const before = stub.posted.length;
    proxy.post({ type: 'DISPOSE_GRID', gridId: 1 });
    expect(stub.posted.length).toBe(before);
  });
});

describe('SimWorkerProxy forces and the hull link (Phase B)', () => {
  it('transfers the sample buffer, numbers requests, and hands results to the one listener', async () => {
    const stub = stubWorker();
    const proxy = new SimWorkerProxy(stub.worker);
    const onForces = vi.fn();
    proxy.onForces(onForces);
    const samples = new Float64Array(17);
    const seq = proxy.requestForces(3, -1, 2, samples, 1);
    const posted = stub.posted.at(-1)!;
    expect(posted.command).toMatchObject({ type: 'FORCES', seq, gridId: 3, originX: -1, originZ: 2, count: 1 });
    expect(posted.transfer).toEqual([samples.buffer]);
    expect(proxy.requestForces(3, 0, 0, new Float64Array(17), 1)).toBe(seq! + 1);

    stub.reply({ type: 'FORCES', seq: seq!, count: 1, results: samples, calls: 1, computeMicros: 9 });
    await Promise.resolve();
    expect(onForces).toHaveBeenCalledWith({ seq, count: 1, results: samples, calls: 1, computeMicros: 9 });
  });

  it('sends nothing once the worker is dead', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = stubWorker();
    const proxy = new SimWorkerProxy(stub.worker);
    stub.reply({ type: 'ERROR', error: 'gone', fatal: true });
    await Promise.resolve();
    expect(proxy.requestForces(1, 0, 0, new Float64Array(17), 1)).toBeNull();
  });

  it('transfers its end of the hull link', () => {
    const stub = stubWorker();
    const proxy = new SimWorkerProxy(stub.worker);
    const port = {} as MessagePort;
    proxy.connectPhysics(port);
    expect(stub.posted.at(-1)).toEqual({ command: { type: 'CONNECT_PHYSICS', port }, transfer: [port] });
  });
});

describe('SimWorkerProxy.requestTile (#487 B)', () => {
  const spec = {
    segmentId: 4,
    path: { points: [0, 0, 0, 0, 0, -10, 0, 0, -20, 0, 0, -30], closed: false, curveType: 'catmullrom' as const, tension: 0.5 },
    canyonWidth: 30,
    waterWidth: 12,
    biome: 'canyonSummer',
    channelProfile: [],
    isSlotCanyon: false,
    isGlacier: false,
    biomeProfile: { id: 'canyonSummer' as const, wallHeight: 15 },
    tubeProfile: null,
  };

  it('pairs each TILE with its request by seq', async () => {
    const { worker } = stubWorker((c, reply) => {
      if (c.type === 'BUILD_TILE') {
        reply({ type: 'TILE', seq: c.seq, meshes: null, placements: null, physicsPlan: null, error: `segment ${c.spec.segmentId}`, buildMicros: c.seq });
      }
    });
    const proxy = new SimWorkerProxy(worker);
    const [a, b] = await Promise.all([proxy.requestTile(spec), proxy.requestTile({ ...spec, segmentId: 5 })]);
    expect(a).toMatchObject({ seq: 1, error: 'segment 4' });
    expect(b).toMatchObject({ seq: 2, error: 'segment 5' });
  });

  it('settles pending tiles with null when the worker dies, and answers null after', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = stubWorker();
    const proxy = new SimWorkerProxy(stub.worker);
    const pending = proxy.requestTile(spec);
    stub.scriptError('worker crashed');
    await expect(pending).resolves.toBeNull();
    await expect(proxy.requestTile(spec)).resolves.toBeNull();
  });
});

describe('SimWorkerProxy.requestParseGlb (#597 B)', () => {
  it('transfers the bytes and pairs each GLB with its request by seq', async () => {
    const { worker } = stubWorker((c, reply) => {
      if (c.type === 'PARSE_GLB') {
        reply({ type: 'GLB', seq: c.seq, parsed: null, error: `${c.bytes.byteLength} B, ${c.levels} levels`, parseMicros: 0 });
      }
    });
    const proxy = new SimWorkerProxy(worker);
    const bytes = new ArrayBuffer(16);
    const [a, b] = await Promise.all([proxy.requestParseGlb(bytes, 3), proxy.requestParseGlb(new ArrayBuffer(8), 1)]);
    expect(a).toMatchObject({ seq: 1, parsed: null, error: '16 B, 3 levels' });
    expect(b).toMatchObject({ seq: 2, error: '8 B, 1 levels' });
    const parse = worker.postMessage.mock.calls.find(([c]) => c.type === 'PARSE_GLB');
    expect(parse?.[1]).toEqual([bytes]);
  });

  it('settles a pending parse with null when the worker dies, and answers null after', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = stubWorker();
    const proxy = new SimWorkerProxy(stub.worker);
    const pending = proxy.requestParseGlb(new ArrayBuffer(4), 1);
    stub.scriptError('worker crashed');
    await expect(pending).resolves.toBeNull();
    await expect(proxy.requestParseGlb(new ArrayBuffer(4), 1)).resolves.toBeNull();
  });
});

describe('joinSimWorkerProxy (#640)', () => {
  it('answers null at once, and starts no worker, when no handshake was started', async () => {
    await expect(joinSimWorkerProxy()).resolves.toBeNull();
    // Still none started: a later getSimWorkerProxy builds the first worker.
    const factory = vi.fn(() => stubWorker((c, reply) => c.type === 'INIT' && reply({ type: 'READY', abi: 11 })).worker);
    await getSimWorkerProxy(factory);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('waits for a handshake in flight and answers its worker once READY', async () => {
    let ready: (() => void) | null = null;
    const stub = stubWorker((c, reply) => {
      if (c.type === 'INIT') ready = () => reply({ type: 'READY', abi: 11 });
    });
    const started = getSimWorkerProxy(() => stub.worker);
    let joined: SimWorkerProxy | null | undefined;
    const join = joinSimWorkerProxy().then((p) => (joined = p));
    await vi.waitFor(() => expect(ready).not.toBeNull());
    expect(joined).toBeUndefined();
    ready!();
    await join;
    expect(joined).toBe(await started);
  });

  it('answers null when the handshake fails, or the worker dies after it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = stubWorker();
    const pending = getSimWorkerProxy(() => failing.worker);
    const join = joinSimWorkerProxy();
    failing.scriptError('Failed to fetch simWorker.js');
    await expect(pending).rejects.toThrow();
    await expect(join).resolves.toBeNull();

    resetSimWorkerProxyForTests();
    const live = stubWorker((c, reply) => c.type === 'INIT' && reply({ type: 'READY', abi: 11 }));
    await getSimWorkerProxy(() => live.worker);
    await expect(joinSimWorkerProxy()).resolves.not.toBeNull();
    live.scriptError('worker crashed');
    await expect(joinSimWorkerProxy()).resolves.toBeNull();
  });
});
