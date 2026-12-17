/**
 * meshoptDecoder — three's MeshoptDecoder as one lazy, ready module (#597 B).
 *
 * Shared by the sim worker's PARSE_GLB (simWorkerCore.ts) and the main-thread paths in
 * AssetPack (the `?simWorker=0` parse and the GLTFLoader decode of a textured pack), so each
 * thread instantiates the decoder's wasm once. A dynamic import: neither the entry chunk nor
 * the sim worker's boot carries it, and a session that never loads a pack never fetches it.
 */
import type { MeshoptDecoder as MeshoptDecoderType } from 'three/addons/libs/meshopt_decoder.module.js';
import { lazyModule } from '../utils/lazyModule';

const decoderModule = lazyModule(() => import('three/addons/libs/meshopt_decoder.module.js'));

/** The decoder once its wasm is instantiated. */
export async function loadMeshoptDecoder(): Promise<typeof MeshoptDecoderType> {
  const { MeshoptDecoder } = await decoderModule.load();
  await MeshoptDecoder.ready;
  return MeshoptDecoder;
}
