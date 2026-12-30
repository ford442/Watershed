/**
 * foliageOptions.ts — the tunables each foliage surface host (tree, vegetation,
 * rock) accepts. Pure types, shared by `createFoliageSurfaceMaterial` and the
 * node graphs in `FoliageNodeMaterials`.
 */

export interface TreeShaderOptions {
  windStrength?: number;
  windSpeed?: number;
  sssColor?: string;
  sssStrength?: number;
  waterLevel?: number;
  rustleRadius?: number;
  rustleStrength?: number;
}

/** `'blade'` sways by height from the ground; `'bob'` is a vertical bob + drift for flat things like lily pads. */
export type VegetationShaderMode = 'blade' | 'bob';

export interface VegetationShaderOptions {
  plantHeight?: number;
  windStrength?: number;
  windSpeed?: number;
  mode?: VegetationShaderMode;
}

export interface RockShaderOptions {
  waterLevel?: number;
  mossStrength?: number;
  mossColor?: string;
  lichenColor?: string;
  streakStrength?: number;
  streakColor?: string;
  bandStrength?: number;
  bandScale?: number;
  dustStrength?: number;
  dustColor?: string;
  wetnessRange?: number;
  rimStrength?: number;
  rimColor?: string;
}

/**
 * What the tree node material reads per vertex, packed into one vec4: wind sway
 * strength, foliage mask, leaf-card mask, per-card seed. One attribute is one vertex
 * buffer, and WebGPU guarantees 8 per pipeline; as four of them (plus a copy of `uv`)
 * an instanced, tinted tree needed 10 and native WebGPU rejected every frame it was in.
 */
export const TREE_FOLIAGE_ATTRIBUTE = 'treeFoliage';
