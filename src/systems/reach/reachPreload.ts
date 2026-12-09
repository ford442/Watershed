/**
 * Reach asset loaders, disposal and preload helpers (split from ReachStreamer.ts).
 */
import * as THREE from 'three';
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { REACH_API_BASE } from '../../constants/game';
import { AssetCache, type FlowMapData } from './reachAssetCache';
import type { AssetRef } from './reachTypes';

// =============================================================================
// Three.js Loaders
// =============================================================================

// run-state: session — a loader
const textureLoader = new THREE.TextureLoader();
textureLoader.crossOrigin = 'anonymous';

// GLTFLoader is ~113 kB of the pre-minify entry and only a manifest that lists models needs
// it, so it is fetched on the first model preload instead of riding in the entry.
// run-state: session — a loader, made once
let gltfLoaderPromise: Promise<GLTFLoader> | null = null;
function getGltfLoader(): Promise<GLTFLoader> {
  gltfLoaderPromise ??= import('three/addons/loaders/GLTFLoader.js').then(({ GLTFLoader: Loader }) => {
    const loader = new Loader();
    loader.crossOrigin = 'anonymous';
    return loader;
  });
  // A failed chunk fetch must not poison every later model preload.
  gltfLoaderPromise.catch(() => {
    gltfLoaderPromise = null;
  });
  return gltfLoaderPromise;
}

// run-state: session — a loader
const audioLoader = new THREE.AudioLoader();
audioLoader.crossOrigin = 'anonymous';

// =============================================================================
// Helper: Recursive Disposal
// =============================================================================

function disposeMaterialTextures(material: THREE.Material) {
  const textureKeys: readonly string[] = [
    'map',
    'lightMap',
    'aoMap',
    'emissiveMap',
    'bumpMap',
    'normalMap',
    'displacementMap',
    'roughnessMap',
    'metalnessMap',
    'alphaMap',
    'envMap',
    'clearcoatMap',
    'clearcoatNormalMap',
    'clearcoatRoughnessMap',
    'sheenColorMap',
    'sheenRoughnessMap',
    'specularMap',
    'specularColorMap',
    'specularIntensityMap',
    'transmissionMap',
    'thicknessMap',
    'iridescenceMap',
    'iridescenceThicknessMap',
    'anisotropyMap',
  ];

  for (const key of textureKeys) {
    // Keys absent on this material class read as undefined.
    const tex: unknown = material[key as keyof THREE.Material];
    if (tex instanceof THREE.Texture) {
      tex.dispose();
    }
  }
}

export function disposeSceneGraph(root: THREE.Object3D) {
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat) continue;
      disposeMaterialTextures(mat);
      mat.dispose();
    }
  });
}

// =============================================================================
// Preload Helpers
// =============================================================================

export function resolveAssetUrl(reachId: string, assetUrl: string): string {
  // If assetUrl is already absolute, use it as-is
  if (assetUrl.startsWith('http://') || assetUrl.startsWith('https://') || assetUrl.startsWith('/')) {
    return assetUrl;
  }
  return `${REACH_API_BASE}/${reachId}/assets/${assetUrl}`;
}

export function preloadTexture(reachId: string, url: string): Promise<THREE.Texture> {
  const fullUrl = resolveAssetUrl(reachId, url);

  return new Promise((resolve, reject) => {
    if (AssetCache.textures.has(fullUrl)) {
      return resolve(AssetCache.textures.get(fullUrl)!);
    }

    textureLoader.load(
      fullUrl,
      (texture) => {
        texture.colorSpace = THREE.SRGBColorSpace;
        AssetCache.textures.set(fullUrl, texture);
        resolve(texture);
      },
      undefined,
      (err) => {
        console.error(`[ReachStreamer] Failed to load texture: ${fullUrl}`, err);
        reject(new Error(`Texture load failed: ${fullUrl}`));
      }
    );
  });
}

export function preloadNoiseTexture(reachId: string, url: string): Promise<THREE.Texture> {
  const fullUrl = resolveAssetUrl(reachId, url);

  return new Promise((resolve, reject) => {
    if (AssetCache.noiseTextures.has(fullUrl)) {
      return resolve(AssetCache.noiseTextures.get(fullUrl)!);
    }

    textureLoader.load(
      fullUrl,
      (texture) => {
        texture.colorSpace = THREE.SRGBColorSpace;
        AssetCache.noiseTextures.set(fullUrl, texture);
        resolve(texture);
      },
      undefined,
      (err) => {
        console.error(`[ReachStreamer] Failed to load noise texture: ${fullUrl}`, err);
        reject(new Error(`Noise texture load failed: ${fullUrl}`));
      }
    );
  });
}

export async function preloadModel(reachId: string, url: string): Promise<THREE.Group> {
  const fullUrl = resolveAssetUrl(reachId, url);

  const cached = AssetCache.models.get(fullUrl);
  if (cached) return cached;

  let gltfLoader: GLTFLoader;
  try {
    gltfLoader = await getGltfLoader();
  } catch (err) {
    console.error(`[ReachStreamer] Failed to load the glTF loader for: ${fullUrl}`, err);
    throw new Error(`Model load failed: ${fullUrl}`, { cause: err });
  }

  return new Promise((resolve, reject) => {
    gltfLoader.load(
      fullUrl,
      (gltf) => {
        AssetCache.models.set(fullUrl, gltf.scene);
        resolve(gltf.scene);
      },
      undefined,
      (err) => {
        console.error(`[ReachStreamer] Failed to load model: ${fullUrl}`, err);
        reject(new Error(`Model load failed: ${fullUrl}`));
      }
    );
  });
}

export function preloadAudio(reachId: string, url: string): Promise<AudioBuffer> {
  const fullUrl = resolveAssetUrl(reachId, url);

  return new Promise((resolve, reject) => {
    if (AssetCache.audioBuffers.has(fullUrl)) {
      return resolve(AssetCache.audioBuffers.get(fullUrl)!);
    }

    audioLoader.load(
      fullUrl,
      (buffer) => {
        AssetCache.audioBuffers.set(fullUrl, buffer);
        resolve(buffer);
      },
      undefined,
      (err) => {
        console.error(`[ReachStreamer] Failed to load audio: ${fullUrl}`, err);
        reject(new Error(`Audio load failed: ${fullUrl}`));
      }
    );
  });
}

export async function preloadShader(reachId: string, url: string): Promise<string> {
  const fullUrl = resolveAssetUrl(reachId, url);

  if (AssetCache.shaders.has(fullUrl)) {
    return AssetCache.shaders.get(fullUrl)!;
  }

  const response = await fetch(fullUrl, { mode: 'cors' });
  if (!response.ok) {
    throw new Error(`Shader fetch failed: ${fullUrl} (${response.status})`);
  }

  const source = await response.text();
  AssetCache.shaders.set(fullUrl, source);
  return source;
}

function extractPngFlowMapData(texture: THREE.Texture): FlowMapData {
  const image = texture.image as HTMLImageElement;
  const width = image.width || 256;
  const height = image.height || 256;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  const imageData = ctx.getImageData(0, 0, width, height);

  // Store RG channels as normalized float vectors [-1, 1]
  const data = new Float32Array(width * height * 2);
  for (let i = 0; i < width * height; i++) {
    const r = imageData.data[i * 4] / 255;
    const g = imageData.data[i * 4 + 1] / 255;
    data[i * 2] = r * 2 - 1;
    data[i * 2 + 1] = g * 2 - 1;
  }

  return { data, width, height };
}

export async function preloadFlowMap(reachId: string, asset: AssetRef): Promise<THREE.Texture | THREE.DataTexture> {
  const fullUrl = resolveAssetUrl(reachId, asset.url);

  if (AssetCache.flowMaps.has(fullUrl)) {
    return AssetCache.flowMaps.get(fullUrl)!;
  }

  const format = asset.format || 'png';

  if (format === 'png') {
    return new Promise((resolve, reject) => {
      textureLoader.load(
        fullUrl,
        (texture) => {
          AssetCache.flowMaps.set(fullUrl, texture);
          try {
            const flowData = extractPngFlowMapData(texture);
            AssetCache.flowMapData.set(fullUrl, flowData);
          } catch (err) {
            console.warn(`[ReachStreamer] Failed to extract CPU flowMap data for ${fullUrl}:`, err);
          }
          resolve(texture);
        },
        undefined,
        (err) => {
          console.error(`[ReachStreamer] Failed to load flowMap: ${fullUrl}`, err);
          reject(new Error(`FlowMap load failed: ${fullUrl}`));
        }
      );
    });
  }

  // raw / json formats -> parse into DataTexture
  const response = await fetch(fullUrl, { mode: 'cors' });
  if (!response.ok) {
    throw new Error(`FlowMap fetch failed: ${fullUrl} (${response.status})`);
  }

  let data: Float32Array;
  let width = 256;
  let height = 256;

  if (format === 'json') {
    const json = await response.json();
    width = json.width || 256;
    height = json.height || 256;
    data = new Float32Array(json.data);
  } else {
    // raw binary
    const arrayBuffer = await response.arrayBuffer();
    data = new Float32Array(arrayBuffer);
  }

  // For CPU sampling, extract RG from RGBA DataTexture
  const cpuData = new Float32Array(width * height * 2);
  for (let i = 0; i < width * height; i++) {
    cpuData[i * 2] = data[i * 4];
    cpuData[i * 2 + 1] = data[i * 4 + 1];
  }
  AssetCache.flowMapData.set(fullUrl, { data: cpuData, width, height });

  const dataTexture = new THREE.DataTexture(
    data,
    width,
    height,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  dataTexture.needsUpdate = true;
  AssetCache.flowMaps.set(fullUrl, dataTexture);
  return dataTexture;
}
