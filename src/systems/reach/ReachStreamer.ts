/**
 * ReachStreamer.ts
 *
 * Background asset streaming system for Watershed River Reaches.
 * Operates outside React Suspense to prevent frame hitches during gameplay.
 * Fetches manifests and assets via the FastAPI storage manager backend.
 */

import type { ReachManifest, StreamResult } from './reachTypes';
import {
  disposeSceneGraph,
  preloadAudio,
  preloadFlowMap,
  preloadModel,
  preloadNoiseTexture,
  preloadShader,
  preloadTexture,
  resolveAssetUrl,
} from './reachPreload';
import { formatValidationErrors } from '../../utils/validationReport';
import { REACH_API_BASE } from '../../constants/game';
import { AssetCache, type FlowMapData } from './reachAssetCache';

export { AssetCache };
export type { FlowMapData };

// =============================================================================
// Public API
// =============================================================================

// run-state: session — the streamer's API object (its asset cache is per page)
export const ReachStreamer = {
  /**
   * Preload a Reach manifest and all of its required assets.
   * Returns the manifest and a summary of loaded assets.
   */
  async preloadReach(reachId: string): Promise<StreamResult> {
    console.log(`[ReachStreamer] Initiating background stream for Reach: ${reachId}`);

    const manifestUrl = `${REACH_API_BASE}/${reachId}/manifest`;
    const errors: string[] = [];

    try {
      const response = await fetch(manifestUrl, { mode: 'cors' });
      if (!response.ok) {
        throw new Error(`Manifest fetch failed: ${response.status} ${response.statusText}`);
      }

      const rawManifest: unknown = await response.json();

      // Validate manifest
      // Loaded on demand: the precompiled schema validator stays out of the entry chunk (#485).
      const { validateReach } = await import('../../utils/reachValidator');
      const validation = validateReach(rawManifest);
      if (!validation.valid) {
        throw new Error(`Invalid Reach manifest:\n${formatValidationErrors(validation)}`);
      }

      const manifest = validation.data;

      // Parse required assets
      const textures = manifest.requiredAssets?.textures || [];
      const noiseTextures = manifest.requiredAssets?.noiseTextures || [];
      const models = manifest.requiredAssets?.models || [];
      const audio = manifest.requiredAssets?.audio || [];
      const shaders = manifest.requiredAssets?.shaders || [];
      const flowMaps = manifest.requiredAssets?.flowMaps || [];

      // Download everything concurrently, catching individual failures
      const texturePromises = textures.map((asset) =>
        preloadTexture(reachId, asset.url).catch((err) => {
          errors.push(err.message);
          return null;
        })
      );

      const noiseTexturePromises = noiseTextures.map((asset) =>
        preloadNoiseTexture(reachId, asset.url).catch((err) => {
          errors.push(err.message);
          return null;
        })
      );

      const modelPromises = models.map((asset) =>
        preloadModel(reachId, asset.url).catch((err) => {
          errors.push(err.message);
          return null;
        })
      );

      const audioPromises = audio.map((asset) =>
        preloadAudio(reachId, asset.url).catch((err) => {
          errors.push(err.message);
          return null;
        })
      );

      const shaderPromises = shaders.map((asset) =>
        preloadShader(reachId, asset.url).catch((err) => {
          errors.push(err.message);
          return null;
        })
      );

      const flowMapPromises = flowMaps.map((asset) =>
        preloadFlowMap(reachId, asset).catch((err) => {
          errors.push(err.message);
          return null;
        })
      );

      const [textureResults, noiseTextureResults, modelResults, audioResults, shaderResults, flowMapResults] =
        await Promise.all([
          Promise.all(texturePromises),
          Promise.all(noiseTexturePromises),
          Promise.all(modelPromises),
          Promise.all(audioPromises),
          Promise.all(shaderPromises),
          Promise.all(flowMapPromises),
        ]);

      // Cache the manifest
      AssetCache.reaches.set(reachId, manifest);

      const result: StreamResult = {
        manifest,
        loaded: {
          textures: textureResults.filter(Boolean).length,
          noiseTextures: noiseTextureResults.filter(Boolean).length,
          models: modelResults.filter(Boolean).length,
          audio: audioResults.filter(Boolean).length,
          shaders: shaderResults.filter(Boolean).length,
          flowMaps: flowMapResults.filter(Boolean).length,
        },
        errors,
      };

      if (errors.length > 0) {
        console.warn(`[ReachStreamer] Reach ${reachId} preloaded with ${errors.length} asset error(s):`, errors);
      } else {
        console.log(`[ReachStreamer] Reach ${reachId} preloaded successfully.`, result.loaded);
      }

      return result;
    } catch (error) {
      console.error(`[ReachStreamer] Failed to preload Reach ${reachId}:`, error);
      throw error;
    }
  },

  /**
   * Evict a Reach and all of its associated assets from memory.
   * Performs recursive disposal of Three.js objects to free GPU/CPU memory.
   */
  evictReach(reachId: string) {
    console.log(`[ReachStreamer] Evicting Reach: ${reachId}`);

    const manifest = AssetCache.reaches.get(reachId);
    if (!manifest) {
      console.warn(`[ReachStreamer] No cached Reach found for eviction: ${reachId}`);
      return;
    }

    const textures = manifest.requiredAssets?.textures || [];
    const noiseTextures = manifest.requiredAssets?.noiseTextures || [];
    const models = manifest.requiredAssets?.models || [];
    const audio = manifest.requiredAssets?.audio || [];
    const shaders = manifest.requiredAssets?.shaders || [];
    const flowMaps = manifest.requiredAssets?.flowMaps || [];

    // Dispose textures
    for (const asset of textures) {
      const fullUrl = resolveAssetUrl(reachId, asset.url);
      const tex = AssetCache.textures.get(fullUrl);
      if (tex) {
        tex.dispose();
        AssetCache.textures.delete(fullUrl);
      }
    }

    // Dispose noise textures
    for (const asset of noiseTextures) {
      const fullUrl = resolveAssetUrl(reachId, asset.url);
      const tex = AssetCache.noiseTextures.get(fullUrl);
      if (tex) {
        tex.dispose();
        AssetCache.noiseTextures.delete(fullUrl);
      }
    }

    // Dispose models (recursive scene graph disposal)
    for (const asset of models) {
      const fullUrl = resolveAssetUrl(reachId, asset.url);
      const model = AssetCache.models.get(fullUrl);
      if (model) {
        disposeSceneGraph(model);
        AssetCache.models.delete(fullUrl);
      }
    }

    // Remove audio buffers
    for (const asset of audio) {
      const fullUrl = resolveAssetUrl(reachId, asset.url);
      AssetCache.audioBuffers.delete(fullUrl);
    }

    // Remove shaders
    for (const asset of shaders) {
      const fullUrl = resolveAssetUrl(reachId, asset.url);
      AssetCache.shaders.delete(fullUrl);
    }

    // Dispose flow maps
    for (const asset of flowMaps) {
      const fullUrl = resolveAssetUrl(reachId, asset.url);
      const flow = AssetCache.flowMaps.get(fullUrl);
      if (flow) {
        flow.dispose();
        AssetCache.flowMaps.delete(fullUrl);
      }
      AssetCache.flowMapData.delete(fullUrl);
    }

    // Remove manifest
    AssetCache.reaches.delete(reachId);

    console.log(`[ReachStreamer] Reach ${reachId} evicted.`);
  },

  /**
   * Check if a Reach manifest is already cached.
   */
  isReachCached(reachId: string): boolean {
    return AssetCache.reaches.has(reachId);
  },

  /**
   * Get a cached Reach manifest (throws if not cached).
   */
  getCachedReach(reachId: string): ReachManifest {
    const manifest = AssetCache.reaches.get(reachId);
    if (!manifest) {
      throw new Error(`Reach ${reachId} not found in cache`);
    }
    return manifest;
  },
};
