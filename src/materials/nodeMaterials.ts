/**
 * nodeMaterials.ts — lazy loader for every TSL/NodeMaterial module.
 *
 * WHY THIS EXISTS: `three/webgpu` is ~800 kB. A static import of it anywhere in
 * the render graph drags the whole WebGPU bundle into the main chunk, which every
 * player would pay for before the renderer starts. So the node materials
 * are imported dynamically, and the material hosts read them through this cache.
 *
 * ORDERING: `createGameRenderer` awaits `loadNodeMaterials()` while building the
 * node renderer, which happens in the Canvas `gl` callback — strictly before any
 * material is constructed inside the scene. By the time FlowingWater or
 * TrackSegment ask for a node material, the module is resolved and the hosts
 * stay synchronous (`requireNodeMaterials`).
 */

export type WaterNodeModule = typeof import('./water/WaterNodeMaterial');
export type RiverNodeModule = typeof import('./RiverNodeMaterial');
export type CanyonNodeModule = typeof import('./CanyonNodeMaterial');
export type SkyNodeModule = typeof import('./sky/SkyNodeMaterial');
export type WeatherNodeModule = typeof import('./weather/WeatherNodeMaterial');
export type VfxNodeModule = typeof import('./vfx/VfxNodeMaterials');
export type FoliageNodeModule = typeof import('./foliage/FoliageNodeMaterials');
export type CritterNodeModule = typeof import('./critters/CritterNodeMaterials');
/** GPU particle fields per host (#595 A.1: kernel, draws, bursts) — gated by rendering/compute/particleComputeGate.ts. */
export type ParticleRecipesModule = typeof import('../rendering/compute/particleRecipes');
/** The visual water field (#595 C: kernel + drivers) — stepped by components/VisualWaterField.tsx. */
export type WaterFieldModule = typeof import('../rendering/compute/waterField');

export interface NodeMaterialModules {
  water: WaterNodeModule;
  river: RiverNodeModule;
  canyon: CanyonNodeModule;
  sky: SkyNodeModule;
  weather: WeatherNodeModule;
  vfx: VfxNodeModule;
  foliage: FoliageNodeModule;
  critters: CritterNodeModule;
  particles: ParticleRecipesModule;
  waterField: WaterFieldModule;
}

let cached: NodeMaterialModules | null = null;
let pending: Promise<NodeMaterialModules> | null = null;

/** Load (or return the cached) node-material modules. Safe to call repeatedly. */
export function loadNodeMaterials(): Promise<NodeMaterialModules> {
  if (cached) return Promise.resolve(cached);
  if (pending) return pending;

  pending = Promise.all([
    import('./water/WaterNodeMaterial'),
    import('./RiverNodeMaterial'),
    import('./CanyonNodeMaterial'),
    import('./sky/SkyNodeMaterial'),
    import('./weather/WeatherNodeMaterial'),
    import('./vfx/VfxNodeMaterials'),
    import('./foliage/FoliageNodeMaterials'),
    import('./critters/CritterNodeMaterials'),
    import('../rendering/compute/particleRecipes'),
    import('../rendering/compute/waterField'),
  ]).then(([water, river, canyon, sky, weather, vfx, foliage, critters, particles, waterField]) => {
    cached = { water, river, canyon, sky, weather, vfx, foliage, critters, particles, waterField };
    pending = null;
    return cached;
  });

  return pending;
}

/** Synchronous accessor — null until `loadNodeMaterials()` has resolved. */
export function getLoadedNodeMaterials(): NodeMaterialModules | null {
  return cached;
}

/**
 * The loaded node-material modules, for the material hosts. There is no other
 * material language to fall back to: `createGameRenderer` awaits
 * `loadNodeMaterials()` before any scene host runs, so reaching a host without
 * it is a wiring bug, and says so.
 */
export function requireNodeMaterials(): NodeMaterialModules {
  if (!cached) {
    throw new Error('[nodeMaterials] A material host ran before loadNodeMaterials() resolved.');
  }
  return cached;
}

/** Test seam — drops the cache so a test can assert the not-yet-loaded path. */
export function resetNodeMaterialsCache(): void {
  cached = null;
  pending = null;
}
