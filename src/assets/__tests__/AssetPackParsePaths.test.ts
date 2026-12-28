/**
 * loadPack's parse paths end to end (#597 B / #640): which thread parses a pack GLB, when the
 * GLTFLoader chunk is fetched, and that every failure ends in a fallback or the primitive.
 *
 * The live-worker cases drive a real SimWorkerProxy whose stub worker hands PARSE_GLB to the
 * real worker core (createSimWorkerCore), so the protocol, the transfer and the seq pairing
 * are the shipped ones. `three/addons/loaders/GLTFLoader.js` is wrapped, per test, to count its
 * imports, so the count is "did this load fetch the loader chunk".
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { SimWorkerProxy } from '../../sim/createSimWorkerProxy';
import type { SimWorkerCommand, SimWorkerLike, SimWorkerResponse } from '../../sim/simWorkerProtocol';
import { PACKS_DIR, diskFetch, readCommittedManifest } from './packFixtures';

const hoisted = vi.hoisted(() => ({ worker: null as unknown, gltfImports: 0 }));

vi.mock('../../sim/createSimWorkerProxy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../sim/createSimWorkerProxy')>()),
  joinSimWorkerProxy: async () => hoisted.worker,
}));

const HULL = 'raft.hull.default';

beforeEach(() => {
  vi.resetModules();
  hoisted.worker = null;
  hoisted.gltfImports = 0;
  // Registered per test (doMock, not the hoisted mock, whose module would stay cached across
  // resetModules): the factory runs on this test's first import of the loader chunk, so the
  // count is per test whatever the order.
  vi.doMock('three/addons/loaders/GLTFLoader.js', async (importOriginal) => {
    hoisted.gltfImports += 1;
    return importOriginal();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Listener = (event: { data?: SimWorkerResponse; message?: string; preventDefault?: () => void }) => void;

/**
 * A live session worker: `onParse` decides what happens to each PARSE_GLB. `answer` runs it
 * through the real worker core; `die` fires the worker's `error` event, as a crashed worker does.
 */
async function liveWorker(onParse: 'answer' | 'die') {
  const { SimWorkerProxy: Proxy } = await vi.importActual<typeof import('../../sim/createSimWorkerProxy')>(
    '../../sim/createSimWorkerProxy',
  );
  const { createSimWorkerCore } = await import('../../sim/simWorkerCore');
  const listeners = { message: new Set<Listener>(), error: new Set<Listener>(), messageerror: new Set<Listener>() };
  // PARSE_GLB never touches the native module: an empty stand-in proves it.
  const core = createSimWorkerCore({} as never, (data) => {
    queueMicrotask(() => listeners.message.forEach((l) => l({ data })));
  });
  const parses: Array<Extract<SimWorkerCommand, { type: 'PARSE_GLB' }>> = [];
  const worker = {
    postMessage: (command: SimWorkerCommand) => {
      if (command.type !== 'PARSE_GLB') return;
      parses.push(command);
      if (onParse === 'answer') core.handle(command);
      else queueMicrotask(() => listeners.error.forEach((l) => l({ message: 'worker crashed', preventDefault: () => {} })));
    },
    addEventListener: (type: keyof typeof listeners, l: Listener) => listeners[type].add(l),
    removeEventListener: (type: keyof typeof listeners, l: Listener) => listeners[type].delete(l),
  } as unknown as SimWorkerLike;
  const proxy: SimWorkerProxy = new Proxy(worker);
  hoisted.worker = proxy;
  return { proxy, parses };
}

function committedBytes(pack: string, file: string): ArrayBuffer {
  const bytes = fs.readFileSync(path.join(PACKS_DIR, pack, file));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * The core pack served with the hull swapped for `hull` (its size and sha256 written into the
 * manifest, so it passes verification and reaches the parser) and/or flagged textured.
 */
function corePackWith(opts: { hull?: ArrayBuffer; textures?: boolean }): typeof fetch {
  const manifest = readCommittedManifest('core') as { assets: Record<string, Record<string, unknown>> };
  const entry = manifest.assets[HULL]!;
  const hull = opts.hull ?? committedBytes('core', entry['file'] as string);
  entry['bytes'] = hull.byteLength;
  entry['sha256'] = createHash('sha256').update(new Uint8Array(hull)).digest('hex');
  if (opts.textures !== undefined) entry['textures'] = opts.textures;
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('manifest.json')) return new Response(JSON.stringify(manifest), { status: 200 });
    if (url.includes(`${HULL}.glb`)) return new Response(hull.slice(0), { status: 200 });
    // The pack's other assets (the kayak's) are served as committed.
    const other = Object.keys(manifest.assets).find((id) => url.includes(`${id}.glb`));
    if (other) return new Response(committedBytes('core', `${other}.glb`), { status: 200 });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

/** The hull with its GLB magic overwritten, and the hull cut short mid-BIN chunk. */
function malformedHulls(): Record<string, ArrayBuffer> {
  const good = committedBytes('core', `${HULL}.glb`);
  const badMagic = good.slice(0);
  new DataView(badMagic).setUint32(0, 0x58585858, true);
  return { 'bad magic': badMagic, truncated: good.slice(0, Math.floor(good.byteLength * 0.6)) };
}

function triangles(levels: readonly THREE.Object3D[]): number[] {
  return levels.map((level) => {
    let tris = 0;
    level.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh) tris += mesh.geometry.index!.count / 3;
    });
    return tris;
  });
}

/** One parse per asset of the pack. */
const PACK_ASSETS = Object.keys((readCommittedManifest('core') as { assets: object }).assets).length;

async function expectHullLoaded(pack: { assets: ReadonlyMap<string, { entry: { lods: readonly { triangles: number }[] }; levels: readonly THREE.Object3D[] }> }) {
  const hull = pack.assets.get(HULL)!;
  expect(triangles(hull.levels)).toEqual(hull.entry.lods.map((l) => l.triangles));
}

describe('loadPack parse paths', () => {
  it('a live worker parses the pack, and the GLTFLoader chunk is never requested', async () => {
    const { parses } = await liveWorker('answer');
    const { loadPack } = await import('../AssetPack');
    await expectHullLoaded(await loadPack('core', { base: '/', fetchImpl: diskFetch() }));
    expect(parses).toHaveLength(PACK_ASSETS);
    expect(hoisted.gltfImports).toBe(0);
  });

  it('no worker (?simWorker=0, a failed handshake): the same parse on the main thread, no GLTFLoader', async () => {
    const { loadPack } = await import('../AssetPack');
    await expectHullLoaded(await loadPack('core', { base: '/', fetchImpl: diskFetch() }));
    expect(hoisted.gltfImports).toBe(0);
  });

  it('a worker that dies mid-request: the pending parse settles and the main thread parses instead', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { proxy, parses } = await liveWorker('die');
    const { loadPack } = await import('../AssetPack');
    await expectHullLoaded(await loadPack('core', { base: '/', fetchImpl: diskFetch() }));
    expect(parses).toHaveLength(1);
    expect(proxy.failed).toBeTruthy();
    expect(hoisted.gltfImports).toBe(0);
  });

  for (const [label, hull] of Object.entries(malformedHulls())) {
    it(`a malformed GLB (${label}): the worker's error, then the main thread's, rejects the load; no GLTFLoader`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { parses } = await liveWorker('answer');
      const { loadPack } = await import('../AssetPack');
      const error: unknown = await loadPack('core', { base: '/', fetchImpl: corePackWith({ hull }) }).catch((e: unknown) => e);
      // Not handed to GLTFLoader: it cannot read a broken file either.
      expect(hoisted.gltfImports).toBe(0);
      expect(String((error as Error | undefined)?.message)).toMatch(/^glb parse: /);
      // Every asset is parsed; only the hull's fails.
      expect(parses).toHaveLength(PACK_ASSETS);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/worker parse of raft\.hull\.default failed/));
    });
  }

  it('a textured asset skips the parser: GLTFLoader takes it, and the worker is never asked', async () => {
    const { parses } = await liveWorker('answer');
    const { loadPack } = await import('../AssetPack');
    // No renderer: KTX2 support detection cannot run, so this load fails after choosing GLTFLoader.
    await expect(loadPack('core', { base: '/', fetchImpl: corePackWith({ textures: true }) })).rejects.toThrow(/needs the renderer/);
    // The textured hull skips the worker; the pack's other assets still go to it.
    expect(parses).toHaveLength(PACK_ASSETS - 1);
    expect(hoisted.gltfImports).toBe(1);
  });
});

describe('a failed parse never reaches the scene', () => {
  const cases: Array<[string, () => typeof fetch]> = [
    ...Object.entries(malformedHulls()).map(([label, hull]): [string, () => typeof fetch] => [`malformed (${label})`, () => corePackWith({ hull })]),
    ['textured, no renderer', () => corePackWith({ textures: true })],
  ];
  for (const [label, fetchImpl] of cases) {
    it(`${label}: the registry marks the prop failed and consumers keep the primitive`, async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await liveWorker('answer');
      vi.stubGlobal('fetch', fetchImpl());
      const { getAsset, getAssetStatus, requestAsset, subscribeAssets } = await import('../AssetRegistry');
      const settled = new Promise<void>((resolve) => {
        const off = subscribeAssets(() => {
          if (getAssetStatus(HULL) !== 'loading') {
            off();
            resolve();
          }
        });
      });
      expect(() => requestAsset(HULL)).not.toThrow();
      await settled;
      expect(getAssetStatus(HULL)).toBe('failed');
      expect(getAsset(HULL)).toBeNull();
    });
  }
});
