/**
 * glbParse (#597 B): the worker's PARSE_GLB and the `?simWorker=0` main-thread parse give
 * identical attribute buffers, and both match three's GLTFLoader on every committed pack.
 * The reference decodes with three's vendored meshopt decoder; the parse under test with the
 * game's (`meshoptimizer/decoder`, assets/meshoptDecoder.ts), so the two sides share no decoder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GlbUnsupportedError, parseGlb, parsedGlbTransferables, type ParsedGlb } from '../glbParse';
import { buildGlbLevels } from '../glbBuild';
import { loadMeshoptDecoder } from '../meshoptDecoder';
import { levelsOf, loadPack, resetAssetPacks } from '../AssetPack';
import { parsePackManifest, type PackAssetEntry } from '../packManifest';
import { createSimWorkerCore } from '../../sim/simWorkerCore';
import type { SimWorkerResponse } from '../../sim/simWorkerProtocol';
import { PACKS_DIR, diskFetch, readCommittedManifest } from './packFixtures';

afterEach(() => resetAssetPacks());

function committedAssets(): Array<{ pack: string; name: string; entry: PackAssetEntry; bytes: ArrayBuffer }> {
  const out: Array<{ pack: string; name: string; entry: PackAssetEntry; bytes: ArrayBuffer }> = [];
  for (const pack of fs.readdirSync(PACKS_DIR).sort()) {
    const manifest = parsePackManifest(readCommittedManifest(pack), pack as never);
    for (const [name, entry] of Object.entries(manifest.assets)) {
      const file = fs.readFileSync(path.join(PACKS_DIR, pack, entry.file));
      out.push({ pack, name, entry, bytes: file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer });
    }
  }
  return out;
}

/** Every mesh of a level, in traversal order, with its world-space-free geometry. */
function meshesOf(level: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  level.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) meshes.push(child as THREE.Mesh);
  });
  return meshes;
}

/** An attribute's stored values, de-interleaved (GLTFLoader keeps strided views; normalized
 *  getters would dequantise, so the raw integers are compared). */
function valuesOf(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): number[] {
  const out: number[] = [];
  for (let i = 0; i < attribute.count; i += 1) {
    for (let c = 0; c < attribute.itemSize; c += 1) out.push(rawComponent(attribute, i, c));
  }
  return out;
}

function rawComponent(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number, c: number): number {
  if ((attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) {
    const a = attribute as THREE.InterleavedBufferAttribute;
    return a.data.array[i * a.data.stride + a.offset + c] as number;
  }
  return (attribute as THREE.BufferAttribute).array[i * attribute.itemSize + c] as number;
}

async function decodeWithLoader(bytes: ArrayBuffer, name: string, entry: PackAssetEntry): Promise<THREE.Object3D[]> {
  await MeshoptDecoder.ready;
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  // Through a Response, as AssetPack fetches: GLTFLoader's `instanceof ArrayBuffer` must see
  // this realm's ArrayBuffer, not node:fs's.
  const gltf = await loader.parseAsync(await new Response(bytes).arrayBuffer(), '/');
  return levelsOf(name, entry, gltf.scene);
}

/** Run PARSE_GLB through the real worker core and return its GLB answer. */
async function parseOnWorkerCore(bytes: ArrayBuffer, levels: number) {
  const out: Array<{ response: SimWorkerResponse; transfer: Transferable[] }> = [];
  // PARSE_GLB never touches the native module: an empty stand-in proves it.
  const core = createSimWorkerCore({} as never, (response, transfer = []) => {
    out.push({ response, transfer });
  });
  core.handle({ type: 'PARSE_GLB', seq: 7, bytes, levels });
  await vi.waitFor(() => expect(out).toHaveLength(1));
  const { response, transfer } = out[0]!;
  if (response.type !== 'GLB') throw new Error(`expected GLB, got ${response.type}`);
  return { response, transfer };
}

describe('parseGlb', () => {
  const assets = committedAssets();

  it('covers at least the core hull', () => {
    expect(assets.map((a) => `${a.pack}/${a.name}`)).toContain('core/raft.hull.default');
  });

  for (const { pack, name, entry, bytes } of assets) {
    it(`${pack}/${name}: the worker and main-thread parses are identical and match GLTFLoader`, async () => {
      const main = parseGlb(bytes.slice(0), entry.lods.length, await loadMeshoptDecoder());
      const { response, transfer } = await parseOnWorkerCore(bytes.slice(0), entry.lods.length);
      expect(response.seq).toBe(7);
      const worker = response.parsed as ParsedGlb;
      expect(worker).not.toBeNull();
      // Same tables, same bytes in every array (structured equality covers the typed arrays).
      expect(worker).toEqual(main);
      // Every array rides the transfer list once, and nothing else does.
      expect(new Set(transfer)).toEqual(new Set(parsedGlbTransferables(worker)));
      expect(transfer).toHaveLength(new Set(transfer).size);

      const ours = buildGlbLevels(main);
      const theirs = await decodeWithLoader(bytes.slice(0), name, entry);
      expect(ours).toHaveLength(entry.lods.length);
      ours.forEach((level, i) => {
        const reference = theirs[i]!;
        expect(level.name).toBe(`lod${i}`);
        expect(level.parent).toBeNull();
        level.updateMatrixWorld(true);
        reference.updateMatrixWorld(true);
        const a = meshesOf(level);
        const b = meshesOf(reference);
        expect(a).toHaveLength(b.length);
        a.forEach((mesh, m) => {
          const ref = b[m]!;
          expect(mesh.matrixWorld.toArray()).toEqual(ref.matrixWorld.toArray());
          const names = Object.keys(ref.geometry.attributes).sort();
          expect(Object.keys(mesh.geometry.attributes).sort()).toEqual(names);
          for (const attr of names) {
            const x = mesh.geometry.getAttribute(attr);
            const y = ref.geometry.getAttribute(attr);
            expect(x.normalized, attr).toBe(y.normalized);
            expect(x.itemSize, attr).toBe(y.itemSize);
            expect(valuesOf(x), attr).toEqual(valuesOf(y));
          }
          expect(Array.from(mesh.geometry.index!.array)).toEqual(Array.from(ref.geometry.index!.array));
          const mat = mesh.material as THREE.MeshStandardMaterial;
          const refMat = ref.material as THREE.MeshStandardMaterial;
          expect(mat.color.toArray()).toEqual(refMat.color.toArray());
          expect([mat.metalness, mat.roughness, mat.vertexColors, mat.side, mat.transparent]).toEqual([
            refMat.metalness,
            refMat.roughness,
            refMat.vertexColors,
            refMat.side,
            refMat.transparent,
          ]);
        });
      });
    });
  }

  it('refuses a file outside its scope with GlbUnsupportedError, and the worker says so', async () => {
    const decoder = await loadMeshoptDecoder();
    const json = new TextEncoder().encode(
      JSON.stringify({ asset: { version: '2.0' }, extensionsRequired: ['KHR_draco_mesh_compression'] }).padEnd(80, ' '),
    );
    const glb = new ArrayBuffer(12 + 8 + json.byteLength);
    const view = new DataView(glb);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, glb.byteLength, true);
    view.setUint32(12, json.byteLength, true);
    view.setUint32(16, 0x4e4f534a, true);
    new Uint8Array(glb, 20).set(json);
    expect(() => parseGlb(glb, 1, decoder)).toThrow(GlbUnsupportedError);
    const { response } = await parseOnWorkerCore(glb, 1);
    expect(response.parsed).toBeNull();
    expect(response.unsupported).toBe(true);
  });
});

describe('loadPack parse paths', () => {
  it('parses on the main thread under parseOn: main (the ?simWorker=0 path) with the same triangles', async () => {
    const pack = await loadPack('core', { base: '/', fetchImpl: diskFetch(), parseOn: 'main' });
    const hull = pack.assets.get('raft.hull.default')!;
    hull.levels.forEach((level, i) => {
      let tris = 0;
      for (const mesh of meshesOf(level)) tris += mesh.geometry.index!.count / 3;
      expect(tris).toBe(hull.entry.lods[i]!.triangles);
    });
  });
});
