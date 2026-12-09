/**
 * hostParityFixtures — the fixed sets `hostParity.ts` draws through both
 * backends (#555 Phase A.2): geometry carrying every attribute the hosts read,
 * deterministic textures, and EnhancedSky's layers at one time of day.
 */
import * as THREE from 'three';
import type { MaterialBackend } from '../rendering/materialBackend';
import { materialUniformBag } from '../materials/dual/materialUniformBag';
import {
  createCloudMaterial,
  createMoonMaterial,
  createSkyDomeMaterial,
  createStarMaterial,
} from '../materials/sky/createSkyMaterials';
import { createParticleGeometry, createParticleObject } from '../materials/particles';
import { createRng } from '../math/random';

export interface BuiltHostScene {
  objects: THREE.Object3D[];
  /** Drive time-dependent uniforms through the hosts' own update calls. */
  update?(time: number): void;
}

// ---------------------------------------------------------------------------
// Fixtures: geometry with every attribute the hosts read, deterministic textures
// ---------------------------------------------------------------------------

/** 64×64 mottled rock albedo from the project PRNG — a stand-in for Rock031. */
export function rockAlbedo(): THREE.DataTexture {
  const size = 64;
  const rng = createRng(0x5eed);
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    const x = i % size;
    const y = Math.floor(i / size);
    const v = 0.55 + 0.25 * Math.sin(x * 0.4) * Math.cos(y * 0.3) + 0.2 * rng();
    data[i * 4] = Math.min(255, 150 * v);
    data[i * 4 + 1] = Math.min(255, 128 * v);
    data[i * 4 + 2] = Math.min(255, 104 * v);
    data[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/**
 * A half-pipe channel along −Z (the canyon floor rising into both walls), with
 * the attributes `segmentMeshBuild.ts` gives canyon meshes: uv, uv2, colour
 * bands (dark waterline, tan rim), mossMask at the waterline, highWaterMask
 * just above it.
 */
export function channelGeometry(radius = 7, length = 30): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(1, 1, 64, 48);
  const pos = geometry.attributes['position'] as THREE.BufferAttribute;
  const uv = geometry.attributes['uv'] as THREE.BufferAttribute;
  const n = pos.count;
  const color = new Float32Array(n * 3);
  const mossMask = new Float32Array(n);
  const highWaterMask = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    const theta = (u - 0.5) * 2.4;
    const bump = 0.25 * Math.sin(u * 37) * Math.cos(v * 23);
    const r = radius + bump;
    const x = Math.sin(theta) * r;
    const y = (1 - Math.cos(theta)) * r - 0.2;
    pos.setXYZ(i, x, y, -v * length + 4);
    const h = THREE.MathUtils.clamp(y / (radius * 0.9), 0, 1);
    color[i * 3] = 0.7 + 0.3 * h;
    color[i * 3 + 1] = 0.66 + 0.28 * h;
    color[i * 3 + 2] = 0.6 + 0.22 * h;
    mossMask[i] = Math.max(0, 1 - Math.abs(y - 1.2) / 1.2);
    highWaterMask[i] = Math.max(0, 1 - Math.abs(y - 2.4) / 0.8);
  }
  geometry.setAttribute('uv2', uv.clone());
  geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geometry.setAttribute('mossMask', new THREE.BufferAttribute(mossMask, 1));
  geometry.setAttribute('highWaterMask', new THREE.BufferAttribute(highWaterMask, 1));
  geometry.computeVertexNormals();
  return geometry;
}

/** A conifer cone with TreeShader's attributes (wind weight up the trunk, foliage flags). */
export function treeGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.ConeGeometry(1.1, 3.2, 14, 8);
  geometry.translate(0, 2.1, 0);
  const pos = geometry.attributes['position'] as THREE.BufferAttribute;
  const n = pos.count;
  const windFactor = new Float32Array(n);
  const isFoliage = new Float32Array(n).fill(1);
  const isFoliageCard = new Float32Array(n);
  const leafSeed = new Float32Array(n);
  const color = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    const y = pos.getY(i);
    windFactor[i] = THREE.MathUtils.clamp((y - 0.5) / 3.2, 0, 1);
    leafSeed[i] = (i * 0.618) % 1;
    color[i * 3] = 0.22;
    color[i * 3 + 1] = 0.42 + 0.1 * windFactor[i];
    color[i * 3 + 2] = 0.2;
  }
  geometry.setAttribute('windFactor', new THREE.BufferAttribute(windFactor, 1));
  geometry.setAttribute('isFoliage', new THREE.BufferAttribute(isFoliage, 1));
  geometry.setAttribute('isFoliageCard', new THREE.BufferAttribute(isFoliageCard, 1));
  geometry.setAttribute('leafSeed', new THREE.BufferAttribute(leafSeed, 1));
  geometry.setAttribute('cardUv', (geometry.attributes['uv'] as THREE.BufferAttribute).clone());
  geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
  return geometry;
}

export function points(count: number, place: (i: number, rng: () => number) => [number, number, number], attrs: Record<string, (i: number, rng: () => number) => number>): THREE.BufferGeometry {
  const rng = createRng(count * 7919);
  const geometry = new THREE.BufferGeometry();
  const position = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) position.set(place(i, rng), i * 3);
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  for (const [name, fn] of Object.entries(attrs)) {
    const values = new Float32Array(count);
    for (let i = 0; i < count; i += 1) values[i] = fn(i, rng);
    geometry.setAttribute(name, new THREE.BufferAttribute(values, 1));
  }
  return geometry;
}

/** A `points()` layer drawn the way its host draws it on `backend` (materials/particles.ts). */
export function particleLayer(backend: MaterialBackend, geometry: THREE.BufferGeometry, material: THREE.Material) {
  return createParticleObject(
    createParticleGeometry(backend, geometry.attributes as Record<string, THREE.BufferAttribute>),
    material,
  );
}

export function instancedGrid(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  cells: Array<{ position: [number, number, number]; rotationY?: number; scale?: number }>,
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, cells.length);
  const matrix = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  cells.forEach((cell, i) => {
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), cell.rotationY ?? 0);
    const s = cell.scale ?? 1;
    matrix.compose(new THREE.Vector3(...cell.position), q, new THREE.Vector3(s, s, s));
    mesh.setMatrixAt(i, matrix);
  });
  mesh.frustumCulled = false;
  return mesh;
}

export function instanceAttribute(mesh: THREE.InstancedMesh, name: string, values: number[]): void {
  mesh.geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(values), 1));
}

/** Ground for the subjects to sit on: a plain standard material, which both renderers draw alike. */
export function bed(color: THREE.ColorRepresentation = 0x4f5a44): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color, roughness: 0.95 }));
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

export function setUniform(material: THREE.Material, name: string, value: number): void {
  const slot = materialUniformBag(material)?.[name];
  if (slot) slot.value = value;
}

interface SkyState {
  zenith: string;
  horizon: string;
  sun: string;
  sunDir: [number, number, number];
  /** EnhancedSky: cloud opacity is `aboveHorizon * (1 - night) * …`, sunsetBlend is `golden`. */
  cloudOpacity: number;
  sunsetBlend: number;
  /** EnhancedSky: `starAlpha = night`; the milky layer is `night * 0.35`. */
  night: number;
  /** EnhancedSky lerps the moon's opacity toward `night`. */
  moonOpacity: number;
}

function starField(count: number, seedScale: number, size: [number, number]): THREE.BufferGeometry {
  const geometry = points(
      count,
      (_, rng) => {
        const a = rng() * Math.PI * 2;
        const e = 0.15 + rng() * 1.2;
        return [Math.cos(a) * Math.cos(e) * seedScale, Math.sin(e) * seedScale, Math.sin(a) * Math.cos(e) * seedScale];
      },
      { aSize: (_, rng) => size[0] + rng() * size[1], aPhase: (_, rng) => rng() * 6.28, aSpeed: (_, rng) => 0.5 + rng() },
  );
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  return geometry;
}

/** EnhancedSky's layers (dome, clouds, stars, milky way, moon) at one time of day. */
export function skyScene(backend: MaterialBackend, state: SkyState): BuiltHostScene {
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(80, 32, 16),
    createSkyDomeMaterial(backend, {
      zenithColor: new THREE.Color(state.zenith),
      horizonColor: new THREE.Color(state.horizon),
      sunColor: new THREE.Color(state.sun),
      sunDir: new THREE.Vector3(...state.sunDir).normalize(),
    }),
  );
  const cloudMaterial = createCloudMaterial(backend, {
    opacity: state.cloudOpacity,
    sunsetBlend: state.sunsetBlend,
    overcastBlend: 0.1,
    cloudColorA: new THREE.Color('#fff2e2'),
    cloudColorB: new THREE.Color('#ffcc88'),
    sunDir2D: new THREE.Vector3(0.3, 0, 0.3),
  });
  const clouds = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), cloudMaterial);
  clouds.rotation.x = Math.PI / 2;
  clouds.position.y = 30;
  const starMaterial = createStarMaterial(backend, { uOpacity: state.night });
  const stars = particleLayer(backend, starField(600, 70, [1, 2.5]), starMaterial);
  const milkyMaterial = createStarMaterial(backend, { uOpacity: state.night * 0.35 });
  const milky = particleLayer(backend, starField(1500, 72, [0.6, 1.2]), milkyMaterial);
  const moonMaterial = createMoonMaterial(backend, 0.35);
  moonMaterial.opacity = state.moonOpacity;
  const moon = new THREE.Mesh(new THREE.SphereGeometry(2.4, 24, 16), moonMaterial);
  moon.position.set(14, 16, -40);
  return {
    objects: [dome, clouds, milky, stars, moon],
    update: (t) => {
      setUniform(cloudMaterial, 'time', t);
      setUniform(starMaterial, 'uTime', t);
      setUniform(milkyMaterial, 'uTime', t);
    },
  };
}

/** Sim time every scene is drawn at: far enough in that animated terms move. */
export const PARITY_TIME = 2.0;

export interface HostParityScene {
  name: string;
  /** Allowlist paths this scene exercises (scripts/glsl-hosts-allowlist.json). */
  hosts: readonly string[];
  /** Largest pixelmatch-flagged share of the frame (threshold 0.15) that passes. */
  maxMismatch: number;
  camera: { position: [number, number, number]; target: [number, number, number]; fov?: number };
  background?: THREE.ColorRepresentation;
  build(backend: MaterialBackend): BuiltHostScene;
}

export interface HostParityResult {
  scene: string;
  hosts: readonly string[];
  maxMismatch: number;
  /**
   * Materials the TSL draw built that are GLSL underneath (a ShaderMaterial, or an
   * `onBeforeCompile` hook the node renderer ignores): a twin that failed to build
   * and fell back. Any entry fails the scene — its frame says nothing about the twin.
   */
  tslFallbacks: string[];
  glslLuma: number;
  nodeLuma: number;
  glslPng: string;
  nodePng: string;
}
