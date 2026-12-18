/**
 * meshoptDecoder — the meshopt decoder as one lazy, ready module (#597 B).
 *
 * Shared by the sim worker's PARSE_GLB (simWorkerCore.ts) and the main-thread paths in
 * AssetPack (the `?simWorker=0` parse and the GLTFLoader decode of a textured pack), so each
 * thread instantiates the decoder's wasm once. A dynamic import: neither the entry chunk nor
 * the sim worker's boot carries it, and a session that never loads a pack never fetches it.
 *
 * The decoder comes from `meshoptimizer` itself (pinned, the same release `build:assets`
 * encodes with), not three's vendored copy under `three/addons/libs/`: the sim worker's graph
 * may not reach `three` at all (simWorkerGraph.test.ts), and GLTFLoader.setMeshoptDecoder takes
 * this module as it is (the same `supported` / `ready` / `decodeGltfBuffer` surface).
 */
import type { MeshoptDecoder as MeshoptDecoderType } from 'meshoptimizer/decoder';
import { lazyModule } from '../utils/lazyModule';

const decoderModule = lazyModule(() => import('meshoptimizer/decoder'));

/** The decoder once its wasm is instantiated. */
export async function loadMeshoptDecoder(): Promise<typeof MeshoptDecoderType> {
  const { MeshoptDecoder } = await decoderModule.load();
  await MeshoptDecoder.ready;
  return MeshoptDecoder;
}
