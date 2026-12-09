import * as THREE from 'three';
import type { MaterialBackend } from '../../rendering/materialBackend';
import { createDualVfxMaterial } from './vfxDualFactory';
import { getLoadedNodeMaterials } from '../nodeMaterials';
import type { VfxNodeModule } from '../nodeMaterials';
import {
  POND_FOG_FRAGMENT,
  POND_FOG_VERTEX,
  RAINBOW_FRAGMENT,
  RAINBOW_VERTEX,
  SPLASH_BOW_FRAGMENT,
  SPLASH_BOW_VERTEX,
  SUN_SHAFT_MOTE_FRAGMENT,
  SUN_SHAFT_MOTE_VERTEX,
} from './vfxGlslShaders';
import {
  WATERFALL_SHEET_VERTEX,
  WATERFALL_SHEET_FRAGMENT,
  WATERFALL_PLUME_VERTEX,
  WATERFALL_PLUME_FRAGMENT,
  WATERFALL_FOAM_VERTEX,
  WATERFALL_FOAM_FRAGMENT,
  SUN_SHAFT_VERTEX,
  SUN_SHAFT_FRAGMENT,
  MIST_VERTEX,
  MIST_FRAGMENT,
  FIREFLY_VERTEX,
  FIREFLY_FRAGMENT,
  CANYON_DUST_VERTEX,
  CANYON_DUST_FRAGMENT,
  ROCK_FOAM_VERTEX,
  ROCK_FOAM_FRAGMENT,
} from './vfxGlslShadersWorld';

/**
 * The TSL half of every factory below. A static `import * from './VfxNodeMaterials'`
 * here dragged `three/tsl` -> `three.webgpu.js` into the GLSL entry chunk (#485 A),
 * so the node module is read from the lazy cache instead. `tslBuild` closures only
 * run once `createDualVfxMaterial` has seen `nodes.vfx`; if that ever stops being
 * true the throw lands in its try/catch and the material falls back to GLSL.
 */
function vfxNodes(): VfxNodeModule {
  const vfx = getLoadedNodeMaterials()?.vfx;
  if (!vfx) throw new Error('VFX node materials are not loaded');
  return vfx;
}

export function createRainbowMaterial(
  backend: MaterialBackend,
  init: { opacity: number; sunDirection: THREE.Vector3 },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createRainbowMaterial',
    {
      vertexShader: RAINBOW_VERTEX,
      fragmentShader: RAINBOW_FRAGMENT,
      uniforms: {
        time: { value: 0 },
        opacity: { value: init.opacity },
        sunDirection: { value: init.sunDirection.clone().normalize() },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    },
    () => vfxNodes().createRainbowNodeMaterial(init),
  );
}

export function createPondFogMaterial(
  backend: MaterialBackend,
  init: { tintColor: THREE.Color },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createPondFogMaterial',
    {
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      uniforms: {
        time: { value: 0 },
        opacity: { value: 0 },
        tintColor: { value: init.tintColor.clone() },
      },
      vertexShader: POND_FOG_VERTEX,
      fragmentShader: POND_FOG_FRAGMENT,
    },
    () =>
      vfxNodes().createPondFogNodeMaterial({ tintColor: init.tintColor }),
  );
}

export function createSplashBowWaveMaterial(backend: MaterialBackend): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createSplashBowWaveMaterial',
    {
      uniforms: { time: { value: 0 } },
      vertexShader: SPLASH_BOW_VERTEX,
      fragmentShader: SPLASH_BOW_FRAGMENT,
      transparent: true,
      side: THREE.DoubleSide,
    },
    () => vfxNodes().createSplashBowWaveNodeMaterial(),
  );
}

export interface WaterfallSheetInit {
  flowSpeed: number;
  baseOpacity: number;
  layerOffset: number;
  waterColor: THREE.Color;
  deepColor: THREE.Color;
  foamColor: THREE.Color;
}

export function createWaterfallSheetMaterial(
  backend: MaterialBackend,
  init: WaterfallSheetInit,
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createWaterfallSheetMaterial',
    {
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        time: { value: 0 },
        flowSpeed: { value: init.flowSpeed },
        baseOpacity: { value: init.baseOpacity },
        layerOffset: { value: init.layerOffset },
        waterColor: { value: init.waterColor.clone() },
        deepColor: { value: init.deepColor.clone() },
        foamColor: { value: init.foamColor.clone() },
      },
      vertexShader: WATERFALL_SHEET_VERTEX,
      fragmentShader: WATERFALL_SHEET_FRAGMENT,
    },
    () => vfxNodes().createWaterfallSheetNodeMaterial(init),
  );
}

export function createWaterfallPlumeMaterial(
  backend: MaterialBackend,
  init: { intensity: number; colorBase: THREE.Color },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createWaterfallPlumeMaterial',
    {
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        time: { value: 0 },
        intensity: { value: init.intensity },
        colorBase: { value: init.colorBase.clone() },
      },
      vertexShader: WATERFALL_PLUME_VERTEX,
      fragmentShader: WATERFALL_PLUME_FRAGMENT,
    },
    () => vfxNodes().createWaterfallPlumeNodeMaterial(init),
  );
}

export function createWaterfallFoamMaterial(
  backend: MaterialBackend,
  init: { flowSpeed: number; churnBoost: number; colorBase: THREE.Color },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createWaterfallFoamMaterial',
    {
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        time: { value: 0 },
        flowSpeed: { value: init.flowSpeed },
        churnBoost: { value: init.churnBoost },
        colorBase: { value: init.colorBase.clone() },
      },
      vertexShader: WATERFALL_FOAM_VERTEX,
      fragmentShader: WATERFALL_FOAM_FRAGMENT,
    },
    () => vfxNodes().createWaterfallFoamNodeMaterial(init),
  );
}

export function createSunShaftMaterial(
  backend: MaterialBackend,
  init: {
    flowSpeed: number;
    shaftOpacity: number;
    colorBase: THREE.Color;
    warmTint: THREE.Color;
    timeOfDay: number;
  },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createSunShaftMaterial',
    {
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        time: { value: 0 },
        colorBase: { value: init.colorBase.clone() },
        warmTint: { value: init.warmTint.clone() },
        flowSpeed: { value: init.flowSpeed },
        shaftOpacity: { value: init.shaftOpacity },
        timeOfDay: { value: init.timeOfDay },
        speedStreak: { value: 0 },
        sunDirection: { value: new THREE.Vector3(0.1, 1.0, 0.05).normalize() },
        overcastBlend: { value: 0 },
      },
      vertexShader: SUN_SHAFT_VERTEX,
      fragmentShader: SUN_SHAFT_FRAGMENT,
    },
    () =>
      vfxNodes().createSunShaftNodeMaterial({
        flowSpeed: init.flowSpeed,
        shaftOpacity: init.shaftOpacity,
        colorBase: init.colorBase,
        warmTint: init.warmTint,
      }),
  );
}

export function createSunShaftMoteMaterial(
  backend: MaterialBackend,
  init: { colorBase: THREE.Color; opacity: number; flowSpeed: number },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createSunShaftMoteMaterial',
    {
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        time: { value: 0 },
        flowSpeed: { value: init.flowSpeed },
        colorBase: { value: init.colorBase.clone() },
        opacity: { value: init.opacity },
        sunFacing: { value: 1.0 },
      },
      vertexShader: SUN_SHAFT_MOTE_VERTEX,
      fragmentShader: SUN_SHAFT_MOTE_FRAGMENT,
    },
    () =>
      vfxNodes().createSunShaftMoteNodeMaterial({
        colorBase: init.colorBase,
        opacity: init.opacity,
        flowSpeed: init.flowSpeed,
      }),
  );
}

export function createMistMaterial(
  backend: MaterialBackend,
  init: { colorBase: THREE.Color; flowSpeed: number; isSlotCanyon: boolean },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createMistMaterial',
    {
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        time: { value: 0 },
        colorBase: { value: init.colorBase.clone() },
        flowSpeed: { value: init.flowSpeed },
        playerVelocity: { value: 0 },
        isSlotCanyon: { value: init.isSlotCanyon ? 1.0 : 0.0 },
        playerPos: { value: new THREE.Vector3(0, -1000, 0) },
        tintColor: { value: init.colorBase.clone() },
        tintStrength: { value: 0 },
        stormBlend: { value: 0 },
      },
      vertexShader: MIST_VERTEX,
      fragmentShader: MIST_FRAGMENT,
    },
    () =>
      vfxNodes().createMistNodeMaterial({
        colorBase: init.colorBase,
        flowSpeed: init.flowSpeed,
        isSlotCanyon: init.isSlotCanyon,
      }),
  );
}

export function createFireflyMaterial(
  backend: MaterialBackend,
  init: { colorBase: THREE.Color },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createFireflyMaterial',
    {
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        time: { value: 0 },
        colorBase: { value: init.colorBase.clone() },
      },
      vertexShader: FIREFLY_VERTEX,
      fragmentShader: FIREFLY_FRAGMENT,
    },
    () => vfxNodes().createFireflyNodeMaterial(init),
  );
}

export function createCanyonDustMaterial(
  backend: MaterialBackend,
  init: { colorBase: THREE.Color; flowSpeed: number },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createCanyonDustMaterial',
    {
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        time: { value: 0 },
        flowSpeed: { value: init.flowSpeed },
        playerVelocity: { value: 0 },
        colorBase: { value: init.colorBase.clone() },
        densityMul: { value: 1.0 },
      },
      vertexShader: CANYON_DUST_VERTEX,
      fragmentShader: CANYON_DUST_FRAGMENT,
    },
    () => vfxNodes().createCanyonDustNodeMaterial({ colorBase: init.colorBase }),
  );
}

export function createRockFoamMaterial(
  backend: MaterialBackend,
  init: { colorBase: THREE.Color; flowSpeed: number },
): THREE.Material {
  return createDualVfxMaterial(
    backend,
    'createRockFoamMaterial',
    {
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        time: { value: 0 },
        flowSpeed: { value: init.flowSpeed },
        colorBase: { value: init.colorBase.clone() },
      },
      vertexShader: ROCK_FOAM_VERTEX,
      fragmentShader: ROCK_FOAM_FRAGMENT,
    },
    () => vfxNodes().createRockFoamNodeMaterial(init),
  );
}
