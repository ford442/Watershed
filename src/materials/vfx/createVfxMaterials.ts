import type * as THREE from 'three';
import { requireNodeMaterials } from '../nodeMaterials';
import { createVfxMaterial } from './vfxFactory';

export function createRainbowMaterial(init: { opacity: number; sunDirection: THREE.Vector3 }): THREE.Material {
  return createVfxMaterial(() => requireNodeMaterials().vfx.createRainbowNodeMaterial(init));
}

export function createPondFogMaterial(init: { tintColor: THREE.Color }): THREE.Material {
  return createVfxMaterial(() => requireNodeMaterials().vfx.createPondFogNodeMaterial({ tintColor: init.tintColor }));
}

export function createSplashBowWaveMaterial(): THREE.Material {
  return createVfxMaterial(() => requireNodeMaterials().vfx.createSplashBowWaveNodeMaterial());
}

export interface WaterfallSheetInit {
  flowSpeed: number;
  baseOpacity: number;
  layerOffset: number;
  waterColor: THREE.Color;
  deepColor: THREE.Color;
  foamColor: THREE.Color;
}

export function createWaterfallSheetMaterial(init: WaterfallSheetInit): THREE.Material {
  return createVfxMaterial(() => requireNodeMaterials().vfx.createWaterfallSheetNodeMaterial(init));
}

export function createWaterfallPlumeMaterial(init: { intensity: number; colorBase: THREE.Color }): THREE.Material {
  return createVfxMaterial(() => requireNodeMaterials().vfx.createWaterfallPlumeNodeMaterial(init));
}

export function createWaterfallFoamMaterial(init: {
  flowSpeed: number;
  churnBoost: number;
  colorBase: THREE.Color;
}): THREE.Material {
  return createVfxMaterial(() => requireNodeMaterials().vfx.createWaterfallFoamNodeMaterial(init));
}

export function createSunShaftMaterial(init: {
  flowSpeed: number;
  shaftOpacity: number;
  colorBase: THREE.Color;
  warmTint: THREE.Color;
  timeOfDay: number;
}): THREE.Material {
  return createVfxMaterial(() =>
    requireNodeMaterials().vfx.createSunShaftNodeMaterial({
      flowSpeed: init.flowSpeed,
      shaftOpacity: init.shaftOpacity,
      colorBase: init.colorBase,
      warmTint: init.warmTint,
    }),
  );
}

export function createSunShaftMoteMaterial(init: {
  colorBase: THREE.Color;
  opacity: number;
  flowSpeed: number;
}): THREE.Material {
  return createVfxMaterial(() =>
    requireNodeMaterials().vfx.createSunShaftMoteNodeMaterial({
      colorBase: init.colorBase,
      opacity: init.opacity,
      flowSpeed: init.flowSpeed,
    }),
  );
}

export function createMistMaterial(init: {
  colorBase: THREE.Color;
  flowSpeed: number;
  isSlotCanyon: boolean;
}): THREE.Material {
  return createVfxMaterial(() =>
    requireNodeMaterials().vfx.createMistNodeMaterial({
      colorBase: init.colorBase,
      flowSpeed: init.flowSpeed,
      isSlotCanyon: init.isSlotCanyon,
    }),
  );
}

export function createFireflyMaterial(init: { colorBase: THREE.Color }): THREE.Material {
  return createVfxMaterial(() => requireNodeMaterials().vfx.createFireflyNodeMaterial(init));
}

export function createCanyonDustMaterial(init: { colorBase: THREE.Color; flowSpeed: number }): THREE.Material {
  return createVfxMaterial(() =>
    requireNodeMaterials().vfx.createCanyonDustNodeMaterial({ colorBase: init.colorBase }),
  );
}

export function createRockFoamMaterial(init: { colorBase: THREE.Color; flowSpeed: number }): THREE.Material {
  return createVfxMaterial(() => requireNodeMaterials().vfx.createRockFoamNodeMaterial(init));
}
