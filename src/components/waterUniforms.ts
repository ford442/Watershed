// Per-frame water uniform updates for the TSL water material.

import { getAccessPalette, getLiveAssists } from '../systems/settings/accessRuntime';
import type { AccessPalette } from '../systems/settings/access';
import { isLessonReadWater } from '../systems/lessons/lessonRun';
import * as THREE from 'three';
import { getSWEHeightFieldSnapshot } from '../systems/water/SWEHeightField';
import { getWaterFieldSnapshot } from '../rendering/compute/waterFieldSnapshot';
import { useWaterReflectionStore } from '../systems/water/waterReflectionStore';
import { useSessionStore } from '../systems/session/sessionStore';

/**
 * The water material seen through its uniform contract — everything below only
 * touches `uniforms`/`userData`.
 */
export type WaterMaterial = THREE.Material & {
  uniforms: Record<string, THREE.IUniform>;
  userData: {
    waterFlowField?: {
      waterLevel: number;
      flowSpeed: number;
      sampleAt: (position: THREE.Vector3, time: number) => {
        direction: THREE.Vector3;
        speed: number;
      };
    };
  };
};

let blackReflectionFallback: THREE.DataTexture | null = null;

export function getBlackReflectionFallback(): THREE.DataTexture {
  if (!blackReflectionFallback) {
    const data = new Uint8Array([0, 0, 0, 255]);
    blackReflectionFallback = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    blackReflectionFallback.needsUpdate = true;
  }
  return blackReflectionFallback;
}

export interface FlowingWaterUniformFrameInput {
  elapsedTime: number;
  delta: number;
  /** Comfort: reduced motion turns the camera-height turbulence off. */
  reducedMotion: boolean;
  biome: string;
  isNight: boolean;
  flowMap: THREE.Texture | null;
  vehiclePos: THREE.Vector3 | null;
  vehicleVelocity: THREE.Vector3 | null;
  weatherRipple: number;
  wetness: number;
  slushiness: number;
  sunWorldPosition: THREE.Vector3 | null;
  /** Unit vector toward the sun (sky clock); absent leaves `sunDir` as it is. */
  sunDirection?: { x: number; y: number; z: number } | null;
  /** 0 by day, 1 at full night (sky clock); dims the surface like `isNight`. */
  nightFactor?: number;
  isPond: boolean;
  vortexCenter: THREE.Vector3 | null;
  vortexRadius: number;
  vortexIntensity: number;
}

/** The palette each material's reading tints were last set from. */
// run-state: cache — keyed by the material, which goes with its scene
const tinted = new WeakMap<WaterMaterial, Readonly<AccessPalette>>();

/** The camera-height turbulence gain: off under reduced motion, else full. */
export function nearSurfaceTurbulenceGain(reducedMotion: boolean): number {
  return reducedMotion ? 0 : 1;
}

/** Write all frame-driven water uniforms. No-op without a material. */
export function updateFlowingWaterUniforms(
  mat: WaterMaterial | null,
  input: FlowingWaterUniformFrameInput,
): void {
  if (!mat?.uniforms?.['time']) return;

  const {
    elapsedTime,
    delta,
    reducedMotion,
    biome,
    isNight,
    flowMap,
    vehiclePos,
    vehicleVelocity,
    weatherRipple,
    wetness,
    slushiness,
    sunWorldPosition,
    sunDirection,
    nightFactor = 0,
    isPond,
    vortexCenter,
    vortexRadius,
    vortexIntensity,
  } = input;

  mat.uniforms['time'].value = elapsedTime;

  if (mat.uniforms['vehiclePos'] && vehiclePos) {
    mat.uniforms['vehiclePos'].value.copy(vehiclePos);
  } else if (mat.uniforms['vehiclePos']) {
    mat.uniforms['vehiclePos'].value.set(99999.0, 99999.0, 99999.0);
  }
  if (mat.uniforms['vehicleVelocity'] && vehicleVelocity) {
    mat.uniforms['vehicleVelocity'].value.copy(vehicleVelocity);
  } else if (mat.uniforms['vehicleVelocity']) {
    mat.uniforms['vehicleVelocity'].value.set(0.0, 0.0, 0.0);
  }
  if (mat.uniforms['weatherRipple']) {
    mat.uniforms['weatherRipple'].value = weatherRipple;
  }
  if (mat.uniforms['wetness']) {
    mat.uniforms['wetness'].value = wetness;
  }
  if (mat.uniforms['slushiness']) {
    mat.uniforms['slushiness'].value = slushiness;
  }
  // Texture uniforms never go null: they are TextureNodes, which throw at
  // compile without a texture. Black reads as "nothing bound".
  if (mat.uniforms['flowMap']) {
    mat.uniforms['flowMap'].value = flowMap || getBlackReflectionFallback();
  }

  if (mat.uniforms['bioLuminescence']) {
    const isGlacial = biome === 'glacial';
    mat.uniforms['bioLuminescence'].value = (isNight && isGlacial) ? 1.0 : 0.0;
  }
  if (mat.uniforms['timeOfDay']) {
    mat.uniforms['timeOfDay'].value = isNight ? 1.0 : nightFactor;
  }
  if (mat.uniforms['nearSurfaceTurbulence']) {
    mat.uniforms['nearSurfaceTurbulence'].value = nearSurfaceTurbulenceGain(reducedMotion);
  }
  // God rays: slot canyon biome gets shafts; other biomes fade out over ~1s
  if (mat.uniforms['godRayStrength']) {
    const targetGodRay = (biome === 'canyon') ? 0.18 : 0.0;
    mat.uniforms['godRayStrength'].value += (targetGodRay - mat.uniforms['godRayStrength'].value) * Math.min(1, delta * 1.5);
  }
  // The sky clock's sun (god-ray streaks run along its bearing); kept a hair
  // above the horizon so the streaks never invert at night.
  if (mat.uniforms['sunDir'] && sunDirection) {
    mat.uniforms['sunDir'].value.set(sunDirection.x, Math.max(0.05, sunDirection.y), sunDirection.z).normalize();
  }
  if (mat.uniforms['sunWorldPos'] && sunWorldPosition) {
    mat.uniforms['sunWorldPos'].value.copy(sunWorldPosition);
  }
  if (mat.uniforms['isPond']) {
    mat.uniforms['isPond'].value = isPond ? 1.0 : 0.0;
  }
  if (mat.uniforms['vortexCenter']) {
    if (vortexCenter) {
      mat.uniforms['vortexCenter'].value.copy(vortexCenter);
    } else {
      mat.uniforms['vortexCenter'].value.set(99999.0, 0.0, 99999.0);
    }
  }
  if (mat.uniforms['vortexRadius']) {
    mat.uniforms['vortexRadius'].value = vortexRadius || 10;
  }
  if (mat.uniforms['vortexIntensity']) {
    mat.uniforms['vortexIntensity'].value = vortexIntensity || 0;
  }

  // The "read the water" assist (#659 C.3): the tints are re-read only when the palette changes.
  if (mat.uniforms['readWater']) {
    const on = getLiveAssists().readWater || isLessonReadWater();
    mat.uniforms['readWater'].value = on ? 1 : 0;
    const palette = getAccessPalette();
    if (on && tinted.get(mat) !== palette) {
      tinted.set(mat, palette);
      mat.uniforms['readWaterTongue']?.value.set(palette.ok);
      mat.uniforms['readWaterLine']?.value.set(palette.warn);
      mat.uniforms['readWaterEddy']?.value.set(palette.wetHigh);
    }
  }

  const swe = getSWEHeightFieldSnapshot();
  if (mat.uniforms['sweHeightMap']) {
    mat.uniforms['sweHeightMap'].value = swe.texture ?? getBlackReflectionFallback();
  }
  if (mat.uniforms['sweFlowMap']) {
    // (u, w, depth, div) — same grid and fieldVersion as sweHeightMap (sweSurfaceField.ts).
    mat.uniforms['sweFlowMap'].value = swe.flowTexture ?? getBlackReflectionFallback();
  }
  if (mat.uniforms['sweOrigin']) {
    mat.uniforms['sweOrigin'].value.set(swe.originX, swe.originZ);
  }
  if (mat.uniforms['sweCellSize']) {
    mat.uniforms['sweCellSize'].value = swe.cellSize;
  }
  if (mat.uniforms['sweGridSize']) {
    mat.uniforms['sweGridSize'].value.set(swe.width, swe.height);
  }
  if (mat.uniforms['sweEnabled']) {
    mat.uniforms['sweEnabled'].value = swe.enabled && swe.texture && swe.flowTexture ? 1.0 : 0.0;
  }
  if (mat.uniforms['sweDisplacementScale']) {
    // Quality-budgeted amplitude (sweQuality.ts) — 0 on the low preset.
    mat.uniforms['sweDisplacementScale'].value = swe.displacementScale;
  }

  // Visual water field (#595 C): the texture its host last wrote and the window it covers.
  const field = getWaterFieldSnapshot();
  const fieldOn = field.enabled && field.texture !== null;
  if (mat.uniforms['fieldMap']) {
    mat.uniforms['fieldMap'].value = fieldOn ? field.texture : getBlackReflectionFallback();
  }
  if (mat.uniforms['fieldOrigin']) {
    mat.uniforms['fieldOrigin'].value.set(field.originX, field.originZ);
  }
  if (mat.uniforms['fieldCellSize']) {
    mat.uniforms['fieldCellSize'].value = field.cellSize;
  }
  if (mat.uniforms['fieldGridSize']) {
    mat.uniforms['fieldGridSize'].value = field.size;
  }
  if (mat.uniforms['fieldEnabled']) {
    mat.uniforms['fieldEnabled'].value = fieldOn ? 1.0 : 0.0;
  }

  // Planar reflection texture published by WaterReflection (null when pass unmounted)
  if (mat.uniforms['reflectionTexture']) {
    const { texture, strength } = useWaterReflectionStore.getState();
    mat.uniforms['reflectionTexture'].value = texture || getBlackReflectionFallback();
    if (mat.uniforms['reflectionScale']) {
      mat.uniforms['reflectionScale'].value = useSessionStore.getState().renderScale;
    }
    if (mat.uniforms['reflectionStrength']) {
      mat.uniforms['reflectionStrength'].value = texture ? strength : 0.0;
    }
  }
}
