import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import {
  applyRockSampling,
  readRockTextures,
  rendererMaxAnisotropy,
  rockAnisotropyFor,
  tagRockColorSpaces,
} from '../rendering/ktx2Textures';
import { createRiverSurfaceMaterial } from '../materials/river/createRiverSurfaceMaterial';
import { resolveMaterialBackend } from '../rendering/materialBackend';
import { WATER_LEVEL, REACH_API_BASE } from '../constants/game';
import { AssetCache } from '../systems/reach/reachAssetCache';
import { useGameStore } from '../systems/GameState';

/** The treadmill's rock material (PBR maps or fallbacks, reach overrides) and its normal map. Split from TrackManager. */
export function useTrackRockMaterial(reachId: string | null) {
  // PBR texture loading
  // KTX2 (block-compressed in VRAM, no JPG decode) when the GPU has a target
  // format, else the JPGs. A session constant per renderer, decided inside
  // the one resource BootAssetPreloader already started (#466 Phase D).
  const gl = useThree((state) => state.gl);
  const settingsQuality = useGameStore((state) => state.settings.quality);
  const rockTextures = readRockTextures(gl);
  const [colorMap, normalMap, roughnessMap, aoMap, displacementMap] = rockTextures;

  // Fallback texture generator
  const fallbackTextures = useMemo(() => {
    const createFallbackTexture = (colorHex: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = 2;
      canvas.height = 2;
      const ctx = canvas.getContext('2d');
      if (!ctx) return new THREE.CanvasTexture(canvas);
      ctx.fillStyle = colorHex;
      ctx.fillRect(0, 0, 2, 2);
      const texture = new THREE.CanvasTexture(canvas);
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      return texture;
    };

    return {
      colorMap: Object.assign(createFallbackTexture('#8B7355'), { colorSpace: THREE.SRGBColorSpace }),
      normalMap: createFallbackTexture('#8080FF'),
      roughnessMap: createFallbackTexture('#D9D9D9'),
      aoMap: createFallbackTexture('#FFFFFF'),
      displacementMap: createFallbackTexture('#FFFFFF'),
    };
  }, []);

  useEffect(() => {
    const textures = [colorMap, normalMap, roughnessMap, aoMap, displacementMap];
    // Albedo sRGB, data maps linear — on the JPG path too, where an untagged
    // sRGB albedo would be encoded twice by the chain's one sRGB encode (#466).
    tagRockColorSpaces(textures);
    // Repeat + tiling + anisotropy on both paths (JPG and KTX2). Follows the
    // settings preset, not the adaptive one: an anisotropy change re-uploads.
    applyRockSampling(textures, rockAnisotropyFor(rendererMaxAnisotropy(gl), settingsQuality));
  }, [colorMap, normalMap, roughnessMap, aoMap, displacementMap, gl, settingsQuality]);

  // Rock material
  const rockMaterial = useMemo(() => {
    let effectiveColorMap = colorMap || fallbackTextures.colorMap;
    let effectiveNormalMap = normalMap || fallbackTextures.normalMap;
    let effectiveRoughnessMap = roughnessMap || fallbackTextures.roughnessMap;
    let effectiveAoMap = aoMap || fallbackTextures.aoMap;
    let effectiveDisplacementMap = displacementMap || fallbackTextures.displacementMap;

    if (reachId) {
      const manifest = AssetCache.reaches.get(reachId);
      const reachTextures = manifest?.requiredAssets?.textures ?? [];
      const textureById = new Map(reachTextures.map((asset) => [asset.id, asset.url]));
      const resolveTexture = (role: string) => {
        const filename = textureById.get(role);
        if (!filename) return null;
        const url =
          filename.startsWith('http://') ||
          filename.startsWith('https://') ||
          filename.startsWith('/')
            ? filename
            : `${REACH_API_BASE}/${reachId}/assets/${filename}`;
        return AssetCache.textures.get(url) || null;
      };
      effectiveColorMap = resolveTexture('color') || effectiveColorMap;
      effectiveNormalMap = resolveTexture('normal') || effectiveNormalMap;
      effectiveRoughnessMap = resolveTexture('roughness') || effectiveRoughnessMap;
      effectiveAoMap = resolveTexture('ao') || effectiveAoMap;
      effectiveDisplacementMap = resolveTexture('displacement') || effectiveDisplacementMap;
    }

    const hasRealTextures = !!(effectiveColorMap && effectiveNormalMap);

    if (!hasRealTextures) {
      console.log('[TrackManager] Using fallback textures for rock material');
    }

    const material = new THREE.MeshStandardMaterial({
      map: effectiveColorMap as THREE.Texture,
      normalMap: effectiveNormalMap as THREE.Texture,
      roughnessMap: effectiveRoughnessMap as THREE.Texture,
      aoMap: effectiveAoMap as THREE.Texture,
      roughness: 0.85,
      metalness: 0.05,
      vertexColors: true,
      side: THREE.DoubleSide,
      color: hasRealTextures ? new THREE.Color('#ffffff') : new THREE.Color('#8B7355'),
    });
    material.displacementMap = effectiveDisplacementMap as THREE.Texture;

    try {
      return createRiverSurfaceMaterial(resolveMaterialBackend().backend, material, {
        waterLevel: WATER_LEVEL,
        enableMoss: false,
        enableTriplanar: false,
      });
    } catch (err) {
      console.warn('[TrackManager] Failed to extend river material:', err);
      return material;
    }
  }, [aoMap, colorMap, displacementMap, fallbackTextures, normalMap, reachId, roughnessMap]);

  return { rockMaterial, normalMap };
}
