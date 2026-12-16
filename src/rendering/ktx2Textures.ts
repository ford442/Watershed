/**
 * ktx2Textures — compressed rock textures when the GPU can take them (#466 Phase D).
 *
 * `scripts/build-textures.mjs` encodes the Rock031 set to KTX2 (ETC1S/UASTC,
 * mipmapped, rows stored bottom-first). KTX2Loader transcodes to whatever
 * block format the GPU has (ASTC / BC7 / ETC2 / S3TC…), so the textures stay
 * compressed in VRAM and skip the JPG decode stall during segment streaming.
 * A GPU with none of those would get uncompressed RGBA32 out of the
 * transcoder, which costs more than the JPGs, so it keeps the JPGs instead.
 *
 * Session constant per renderer: the format choice never changes mid-run, so
 * the hook in TrackManager calls one loader for the whole session.
 */
import * as THREE from 'three';
import type { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { TRACK_ROCK_TEXTURE_PATHS, TRACK_ROCK_TEXTURE_PATHS_KTX2 } from '../constants/trackTextures';
import { lazyModule } from '../utils/lazyModule';
import { noteOfflineUrls } from '../platform/offlineWarmUrls';


/** KTX2Loader + zstddec + ktx-parse (~80 kB pre-minify) stay out of the entry chunk: a GPU with
 *  no compressed target never fetches them, and the rest fetch them alongside the textures. */
export const ktx2LoaderModule = lazyModule(() => import('three/examples/jsm/loaders/KTX2Loader.js'));

type CompressionSupport = Record<
  'astcSupported' | 'etc1Supported' | 'etc2Supported' | 'dxtSupported' | 'bptcSupported' | 'pvrtcSupported',
  boolean
>;

/** True when at least one block-compressed target format exists on this GPU. */
export function hasCompressedTarget(support: Partial<CompressionSupport> | null | undefined): boolean {
  if (!support) return false;
  return Boolean(
    support.astcSupported ||
      support.bptcSupported ||
      support.etc2Supported ||
      support.dxtSupported ||
      support.etc1Supported ||
      support.pvrtcSupported,
  );
}

type DetectableRenderer = Parameters<KTX2Loader['detectSupport']>[0];

/** The WebGL extensions / WebGPU features KTX2Loader.detectSupport reads. */
const WEBGL_COMPRESSION_EXTENSIONS = [
  'WEBGL_compressed_texture_astc',
  'WEBGL_compressed_texture_etc1',
  'WEBGL_compressed_texture_etc',
  'WEBGL_compressed_texture_s3tc',
  'EXT_texture_compression_bptc',
  'WEBGL_compressed_texture_pvrtc',
  'WEBKIT_WEBGL_compressed_texture_pvrtc',
] as const;
const WEBGPU_COMPRESSION_FEATURES = [
  'texture-compression-astc',
  'texture-compression-etc1',
  'texture-compression-etc2',
  'texture-compression-s3tc',
  'texture-compression-bc',
  'texture-compression-pvrtc',
] as const;

/**
 * Cheap pre-check, no loader needed: does the GPU expose any compressed format at all?
 * `detectSupport` can only switch formats *off* from this set (its Linux/Mesa filter), so a
 * `false` here is final and the loader chunk is never fetched.
 */
export function rendererMayUseKtx2(renderer: unknown): boolean {
  if (!renderer || typeof renderer !== 'object') return false;
  try {
    const r = renderer as {
      isWebGPURenderer?: boolean;
      hasFeature?: (name: string) => boolean;
      extensions?: { has: (name: string) => boolean };
    };
    if (r.isWebGPURenderer === true) {
      return WEBGPU_COMPRESSION_FEATURES.some((name) => Boolean(r.hasFeature?.(name)));
    }
    return WEBGL_COMPRESSION_EXTENSIONS.some((name) => Boolean(r.extensions?.has(name)));
  } catch {
    return false;
  }
}

const decisions = new WeakMap<object, Promise<boolean>>();

/**
 * Whether this renderer should load the KTX2 set. Cached per renderer.
 * Settles `false` without fetching the loader when `rendererMayUseKtx2` does.
 */
export function shouldUseKtx2(renderer: unknown): Promise<boolean> {
  if (!rendererMayUseKtx2(renderer)) return Promise.resolve(false);
  const key = renderer as object;
  let decision = decisions.get(key);
  if (!decision) {
    decision = ktx2LoaderModule.load().then(
      ({ KTX2Loader: Loader }) => {
        try {
          // detectSupport only reads extensions/features into workerConfig; the
          // workers spin up on the first load, not here.
          const probe = new Loader().detectSupport(renderer as DetectableRenderer);
          return hasCompressedTarget((probe as unknown as { workerConfig: CompressionSupport | null }).workerConfig);
        } catch {
          return false;
        }
      },
      () => false,
    );
    decisions.set(key, decision);
  }
  return decision;
}

/**
 * A loader configured for this renderer.
 *
 * No `setTranscoderPath`: with the default empty path, three r185's KTX2Loader
 * fetches its transcoder from `new URL('../libs/basis/basis_transcoder.{js,wasm}',
 * import.meta.url)`, which Vite emits as content-hashed assets of the installed
 * three. The old `./basis/` copy was unhashed (heuristically cached), could
 * drift from the loader across a three bump, and shipped the 527 kB wasm twice.
 */
export function configureKtx2Loader(loader: KTX2Loader, renderer: unknown): void {
  loader.detectSupport(renderer as DetectableRenderer);
}

async function loadKtx2RockTextures(renderer: unknown): Promise<THREE.Texture[]> {
  const { KTX2Loader: Loader } = await ktx2LoaderModule.load();
  const loader = new Loader();
  configureKtx2Loader(loader, renderer);
  noteOfflineUrls(TRACK_ROCK_TEXTURE_PATHS_KTX2);
  return Promise.all(TRACK_ROCK_TEXTURE_PATHS_KTX2.map((url) => loader.loadAsync(url)));
}

function loadJpgRockTextures(): Promise<THREE.Texture[]> {
  const loader = new THREE.TextureLoader();
  noteOfflineUrls(TRACK_ROCK_TEXTURE_PATHS);
  return Promise.all(TRACK_ROCK_TEXTURE_PATHS.map((url) => loader.loadAsync(url)));
}

/**
 * The five Rock031 maps (colour, normal, roughness, AO, displacement), KTX2 when the GPU
 * takes it, else the JPGs. One load per renderer, shared by `BootAssetPreloader` (which
 * starts it during the boot loader) and `TrackManager` (which reads it under Suspense).
 * Loaders use three's default LoadingManager, so drei's progress bar sees both.
 *
 * Never rejects (#639 C.1): a KTX2 set that fails (offline with nothing cached, a
 * transcoder error) falls back to the JPGs, and when those fail too it settles with
 * no maps, so `useTrackRockMaterial` uses its flat fallbacks. A missing rock texture
 * is a plainer canyon, never the error boundary's Application Error.
 */
export async function loadRockTextures(
  renderer: unknown,
  loaders: { ktx2?: (renderer: unknown) => Promise<THREE.Texture[]>; jpg?: () => Promise<THREE.Texture[]> } = {},
): Promise<THREE.Texture[]> {
  const { ktx2 = loadKtx2RockTextures, jpg = loadJpgRockTextures } = loaders;
  // shouldUseKtx2 settles false on any failure of its own (no loader chunk offline included).
  if (await shouldUseKtx2(renderer)) {
    try {
      return await ktx2(renderer);
    } catch (error) {
      console.warn('[rock textures] KTX2 set failed to load; trying the JPGs', error);
    }
  }
  try {
    return await jpg();
  } catch (error) {
    console.warn('[rock textures] failed to load; the canyon uses flat fallback maps', error);
    return [];
  }
}

type RockResource =
  | { status: 'pending'; promise: Promise<void> }
  | { status: 'ready'; value: THREE.Texture[] }
  | { status: 'failed'; error: unknown };

const rockResources = new WeakMap<object, RockResource>();

function rockResourceFor(renderer: object): RockResource {
  let resource = rockResources.get(renderer);
  if (!resource) {
    const pending: RockResource = {
      status: 'pending',
      promise: loadRockTextures(renderer).then(
        (value) => {
          rockResources.set(renderer, { status: 'ready', value });
        },
        (error: unknown) => {
          rockResources.set(renderer, { status: 'failed', error });
        },
      ),
    };
    resource = pending;
    rockResources.set(renderer, resource);
  }
  return resource;
}

/** Start the rock-texture load without reading it (the boot preloader). */
export function preloadRockTextures(renderer: object): void {
  rockResourceFor(renderer);
}

/**
 * Suspense read: the textures once loaded, else throws the pending promise. An empty
 * array means no set loaded (see `loadRockTextures`): the caller uses its fallbacks.
 */
export function readRockTextures(renderer: object): THREE.Texture[] {
  const resource = rockResourceFor(renderer);
  if (resource.status === 'ready') return resource.value;
  if (resource.status === 'failed') throw resource.error;
  throw resource.promise;
}

/**
 * Colour-space tagging both paths share. The KTX2 colour map already carries
 * sRGB from its DFD; the JPG doesn't, and an untagged sRGB albedo would be
 * encoded twice now that the post chain ends with one sRGB encode (#466).
 */
export function tagRockColorSpaces(textures: readonly (THREE.Texture | null | undefined)[]): void {
  textures.forEach((texture, index) => {
    if (!texture) return;
    const colorSpace = index === 0 ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (texture.colorSpace === colorSpace) return;
    texture.colorSpace = colorSpace;
    texture.needsUpdate = true;
  });
}

/** Anisotropy ceiling for the canyon rock set: walls are seen at grazing angles at speed. */
export const ROCK_ANISOTROPY_MAX = 8;
/** `low` keeps a cheaper ceiling — anisotropic taps are bandwidth. */
export const ROCK_ANISOTROPY_LOW = 4;

/** `min(gpuMax, 8)`, `min(gpuMax, 4)` on `low`; 1 when the GPU has no anisotropic filtering. */
export function rockAnisotropyFor(maxAnisotropy: number, quality: string): number {
  const ceiling = quality === 'low' ? ROCK_ANISOTROPY_LOW : ROCK_ANISOTROPY_MAX;
  if (!Number.isFinite(maxAnisotropy) || maxAnisotropy < 1) return 1;
  return Math.max(1, Math.min(Math.floor(maxAnisotropy), ceiling));
}

/**
 * The GPU's anisotropy limit on either renderer: `capabilities.getMaxAnisotropy()`
 * on WebGLRenderer, `getMaxAnisotropy()` on the node renderer. 1 when neither answers.
 */
export function rendererMaxAnisotropy(renderer: unknown): number {
  try {
    const r = renderer as {
      capabilities?: { getMaxAnisotropy?: () => number };
      getMaxAnisotropy?: () => number;
    };
    const value = r?.capabilities?.getMaxAnisotropy?.() ?? r?.getMaxAnisotropy?.();
    return typeof value === 'number' && Number.isFinite(value) ? value : 1;
  } catch {
    return 1;
  }
}

/**
 * Sampler state both rock-texture paths share: repeat wrap, the 4×8 tiling,
 * and anisotropy. three only applies anisotropy on upload, so a change on an
 * already-uploaded texture flags a re-upload; the tiling alone does not.
 */
export function applyRockSampling(
  textures: readonly (THREE.Texture | null | undefined)[],
  anisotropy: number,
): void {
  textures.forEach((texture) => {
    if (!texture) return;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(4, 8);
    if (texture.anisotropy !== anisotropy) {
      texture.anisotropy = anisotropy;
      if (texture.version > 0) texture.needsUpdate = true;
    }
  });
}
