/**
 * shaderWarmupRecipes — one throwaway object per material variant the first
 * seconds of a run draw (#466 audit, Phase B). Built by the same factories the
 * scene uses, with the same feature flags, so each compiles the program the
 * live object will look up — three shares a program between every material
 * whose parameters match, so one warm instance covers every segment's copy.
 *
 * What makes a program differ (and therefore what a recipe must match): the
 * node graph (which the river / rock / tree hosts shape by their flags), which
 * texture slots are bound, `vertexColors` + the colour attribute's item size,
 * instancing, side, transparency/fog flags. Uniform values never matter — so the textures here
 * are 1×1 stand-ins and the uniforms are defaults.
 *
 * A recipe that misses a variant costs one synchronous compile on first draw,
 * exactly as before. One that matches nothing costs a program that sits idle.
 */
import * as THREE from 'three';
import { WATER_LEVEL } from '../constants/game';
import { createRiverSurfaceMaterial } from '../materials/river/createRiverSurfaceMaterial';
import { FLOOR_SURFACE_OPTIONS, wallSurfaceOptions } from '../materials/river/surfaceRecipes';
import { createWaterMaterial } from '../materials/water/createWaterMaterial';
import { createParticleGeometry, createParticleObject } from '../materials/particles';
import { createWeatherParticleMaterial } from '../materials/weather/createWeatherParticleMaterial';
import { createSplashBowWaveMaterial } from '../materials/vfx/createVfxMaterials';
import { createRockSurfaceMaterial, createTreeSurfaceMaterial } from '../materials/foliage/createFoliageSurfaceMaterial';
import { WATER_SURFACE_LAYER } from '../rendering/renderLayers';
import type { ShaderWarmupRecipe } from '../rendering/shaderWarmup';

/** A triangle with every attribute the canyon meshes carry (segmentMeshBuild.ts). */
function canyonGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 2));
  geometry.setAttribute('uv2', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(9).fill(1), 3));
  geometry.setAttribute('mossMask', new THREE.BufferAttribute(new Float32Array(3), 1));
  geometry.setAttribute('highWaterMask', new THREE.BufferAttribute(new Float32Array(3), 1));
  geometry.setAttribute('waterlineHeight', new THREE.BufferAttribute(new Float32Array(3), 1));
  return geometry;
}

function texel(colorSpace: THREE.ColorSpace = THREE.NoColorSpace): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  texture.colorSpace = colorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** TrackManager's rock material: every PBR slot bound, vertex colours, double-sided. */
function rockSource(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    map: texel(THREE.SRGBColorSpace),
    normalMap: texel(),
    roughnessMap: texel(),
    aoMap: texel(),
    roughness: 0.85,
    metalness: 0.05,
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  material.displacementMap = texel();
  return material;
}

function quad(material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(canyonGeometry(), material);
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

function instanced(material: THREE.Material, withColor: boolean): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, 1);
  if (withColor) mesh.setColorAt(0, new THREE.Color(1, 1, 1));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * One particle, drawn the way the host draws its layer (`materials/particles.ts`: the instanced quad), with
 * every per-particle attribute the material reads (`itemSize` per name).
 */
function points(
  material: THREE.Material,
  attributes: Record<string, number>,
): THREE.Object3D {
  const layer: Record<string, THREE.BufferAttribute> = {
    position: new THREE.BufferAttribute(new Float32Array(3), 3),
  };
  for (const [name, itemSize] of Object.entries(attributes)) {
    layer[name] = new THREE.BufferAttribute(new Float32Array(itemSize), itemSize);
  }
  return createParticleObject(createParticleGeometry(layer), material);
}

const FALLING_PARTICLE = { offset: 1, speedVar: 1 };
const SPLASH_PARTICLE = { spawnTime: 1, origin: 3, duration: 1, size: 1 };

function water(): THREE.Mesh {
  const { material } = createWaterMaterial({
    init: {
      flowSpeed: 1,
      waterColor: '#2a6f7a',
      deepColor: '#173d43',
      foamColor: '#ffffff',
      edgeHighlight: '#bfe8ff',
    },
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.layers.set(WATER_SURFACE_LAYER);
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * The warm set: canyon floor + wall (river-extended rock), the river / rock /
 * tree extensions the first segments' props use, water, weather (rain / snow / splash), the splash bow wave, and the
 * plain standard-material shapes most decorations and the runner's props
 * reduce to.
 */
export function shaderWarmupRecipes(): ShaderWarmupRecipe[] {
  return [
    {
      // The floor reads its segment-relative `waterlineHeight` (surfaceRecipes.ts).
      id: 'canyon-floor',
      build: () => quad(createRiverSurfaceMaterial(rockSource(), FLOOR_SURFACE_OPTIONS)),
    },
    {
      // Grade stops and moss colour are uniforms: any biome compiles the same program.
      id: 'canyon-wall',
      build: () => quad(createRiverSurfaceMaterial(rockSource(), wallSurfaceOptions('canyonSummer', false))),
    },
    {
      // Driftwood / pinecone: the river extension without moss, on instances.
      id: 'river-prop',
      build: () => instanced(createRiverSurfaceMaterial(new THREE.MeshStandardMaterial(), { enableMoss: false }), false),
    },
    {
      // Obstacles/Rock: the segment's rock material, and the plain fallback, both instanced.
      id: 'rock-obstacle',
      build: () => [
        instanced(createRockSurfaceMaterial(rockSource()), false),
        instanced(createRockSurfaceMaterial(new THREE.MeshStandardMaterial({ roughness: 0.9 })), false),
      ],
    },
    {
      // Environment/Vegetation: vertex-coloured trees with the wind / SSS extension.
      id: 'tree',
      build: () =>
        instanced(createTreeSurfaceMaterial(new THREE.MeshStandardMaterial({ vertexColors: true }), { waterLevel: WATER_LEVEL }), false),
    },
    { id: 'water', build: () => water() },
    {
      id: 'weather-rain',
      build: () => points(createWeatherParticleMaterial({ kind: 'rain' }), FALLING_PARTICLE),
    },
    {
      id: 'weather-snow',
      build: () => points(createWeatherParticleMaterial({ kind: 'snow' }), FALLING_PARTICLE),
    },
    {
      id: 'weather-splash',
      build: () => points(createWeatherParticleMaterial({ kind: 'splash' }), SPLASH_PARTICLE),
    },
    { id: 'splash-bow-wave', build: () => quad(createSplashBowWaveMaterial()) },
    {
      id: 'standard',
      build: () => [
        quad(new THREE.MeshStandardMaterial()),
        instanced(new THREE.MeshStandardMaterial(), false),
        instanced(new THREE.MeshStandardMaterial(), true),
        instanced(new THREE.MeshStandardMaterial({ transparent: true }), false),
        instanced(new THREE.MeshStandardMaterial({ flatShading: true }), false),
        // Far props that opt out of fog.
        quad(new THREE.MeshStandardMaterial({ fog: false })),
        instanced(new THREE.MeshStandardMaterial({ fog: false }), false),
      ],
    },
    {
      // Unlit: plain, back-faced domes, transparent cards, instanced.
      id: 'basic',
      build: () => [
        quad(new THREE.MeshBasicMaterial()),
        quad(new THREE.MeshBasicMaterial({ side: THREE.BackSide })),
        quad(new THREE.MeshBasicMaterial({ transparent: true })),
        quad(new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })),
        instanced(new THREE.MeshBasicMaterial(), false),
        instanced(new THREE.MeshBasicMaterial({ transparent: true }), false),
      ],
    },
  ];
}
