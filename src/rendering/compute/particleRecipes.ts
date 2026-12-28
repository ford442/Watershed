/**
 * particleRecipes.ts — each particle host's GPU fields, ready to drive (#595 A.1).
 *
 * The CPU hosts spawn particles one by one into pools. On the GPU path a spawn
 * is one burst (`particleBursts.ts`), and the burst shapes live here, next to
 * the fields and draws they feed:
 *
 * - `createSplashGpu` — SplashSystem: splash + foam share a field and a draw
 *   (box cubes in the foam colour), as they shared one InstancedMesh; the raft's
 *   mist crown is a second field (planes, half fade);
 * - `createWaterfallSpray` — a waterfall's chute, filled once, recycled at the
 *   bottom;
 * - `createWeatherGpu` — WeatherSystem's rain and snow columns, their splashes
 *   and the field's rain rings (`weatherRecipes.ts`, #595 C B.2);
 * - `createFieldSprayGpu` — wall spray and mist where the visual water field's
 *   surface diverges (#595 C, B.3): a gated field, candidates over the window;
 * - `createDustGpu` — PillarDustVFX's burst when a pillar shatters.
 *
 * Each recipe matches its CPU host's spawn ranges (the source is named per
 * burst), with the deliberate differences RENDERER.md lists under
 * *GPU particles*. Seeds arrive as a draw from the host's own visual stream.
 *
 * Lazy: this module (and with it the kernel, the draws and three/webgpu) is in
 * the node-material chunk (`materials/nodeMaterials.ts`), which the renderer factory
 * awaits before the scene builds. Hosts reach it through `particleComputeGate.ts`.
 */
import * as THREE from 'three';
import {
  createParticleField,
  type ComputeCapableRenderer,
  type ParticleField,
  type ParticleFieldOptions,
  type ParticleGateTexture,
} from './particleCompute';
import {
  createComputeMeshMaterial,
  createFieldGeometry,
  createFieldMesh,
  type ComputeMeshMaterial,
  type ComputeMeshMaterialOptions,
} from './particleDraw';
import { IMMORTAL_LIFE, burstSeed, dragFromPerFrameDamp } from './particleBursts';

export { createWeatherGpu, type WeatherGpu, type WeatherGpuConfig, type WeatherGpuFrame } from './weatherRecipes';

type Vec = { readonly x: number; readonly y: number; readonly z: number };

/** VFXParticle's `velocity *= 0.98` per 60 Hz frame, as a rate. */
const SPLASH_DRAG = dragFromPerFrameDamp(0.98);
const GRAVITY = -9.8;
/** The mist field: a few bursts' worth (the CPU path draws at most 30). */
const MIST_CAPACITY = 64;
/** Foam's drawn bob (m). The CPU path summed a per-frame sine instead. */
const FOAM_BOB = 0.05;

/** One field and its draw. */
interface Layer {
  readonly field: ParticleField;
  readonly geometry: THREE.InstancedBufferGeometry;
  readonly mesh: THREE.Mesh;
  dispose(): void;
}

function meshLayer(
  capacity: number,
  base: THREE.BufferGeometry,
  options: ComputeMeshMaterialOptions,
  fieldOptions: ParticleFieldOptions = {},
): Layer & { material: ComputeMeshMaterial } {
  const field = createParticleField(capacity, fieldOptions);
  const geometry = createFieldGeometry(base, field.capacity);
  const material = createComputeMeshMaterial(field, options);
  return {
    field,
    geometry,
    material,
    mesh: createFieldMesh(geometry, material),
    dispose() {
      field.dispose();
      geometry.dispose();
      base.dispose();
      material.dispose();
    },
  };
}

// ── SplashSystem ─────────────────────────────────────────────────────────────

export interface SplashGpu {
  /** Splash + foam cubes. */
  readonly splashMesh: THREE.Mesh;
  /** Raft mist crown. */
  readonly mistMesh: THREE.Mesh;
  setFoamColor(color: THREE.ColorRepresentation): void;
  /** An entry / exit splash arc: an even ring (`spawnSplashArc`). */
  emitArc(position: Vec, count: number, seed: number): void;
  /** `spawnCruiseSplash`: a ring around the player at the surface, thrown up and along. */
  emitCruise(position: Vec, waterLevel: number, velocity: { x: number; z: number }, speed: number, count: number, seed: number): void;
  /** `spawnFoam`: drifts along the flow at U(0.5, 1) × flowSpeed. */
  emitFoam(position: Vec, count: number, flowDirection: Vec, flowSpeed: number, seed: number): void;
  /** `spawnMist`. */
  emitMist(position: Vec, count: number, seed: number): void;
  step(renderer: ComputeCapableRenderer, dt: number, waterLevel: number, mist: boolean): void;
  /** Every particle gone, the compiled kernels and materials kept. */
  reset(): void;
  dispose(): void;
}

export function createSplashGpu(capacity: number, foamColor: THREE.ColorRepresentation): SplashGpu {
  const splash = meshLayer(Math.max(64, capacity), new THREE.BoxGeometry(0.15, 0.15, 0.15), {
    shading: 'basic',
    parameters: { color: foamColor, transparent: true, opacity: 0.9 },
    spinAxis: 'y',
    sizeOverLife: 'popShrink',
  });
  const mist = meshLayer(MIST_CAPACITY, new THREE.PlaneGeometry(0.3, 0.3), {
    shading: 'basic',
    parameters: { color: '#ffffff', transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false },
    spinAxis: 'z',
    sizeOverLife: 'halfFade',
  });

  return {
    splashMesh: splash.mesh,
    mistMesh: mist.mesh,
    setFoamColor(color) {
      splash.material.color.set(color);
    },
    emitArc(position, count, seed) {
      splash.field.emit(
        {
          count,
          origin: [position.x, position.y, position.z],
          angleMode: 'even',
          radialSpeed: [2, 5],
          upSpeed: [3, 5],
          life: [0.5, 1],
          size: [0.3, 0.7],
          spin: [-5, 5],
          gravity: GRAVITY,
          drag: SPLASH_DRAG,
          collide: true,
        },
        burstSeed(seed),
      );
    },
    emitCruise(position, waterLevel, velocity, speed, count, seed) {
      const radial = 1 + speed * 0.2;
      const up = 1.5 + speed * 0.15;
      const size = 0.1 + speed * 0.02;
      splash.field.emit(
        {
          count,
          origin: [position.x, waterLevel, position.z],
          offsetMin: [0, 0.1, 0],
          ring: [0.3, 0.8],
          radialSpeed: [radial, radial],
          velocity: [velocity.x * 0.1, 0, velocity.z * 0.1],
          upSpeed: [up, up + 2],
          life: [0.4, 0.8],
          size: [size, size + 0.2],
          spin: [-4, 4],
          gravity: GRAVITY,
          drag: SPLASH_DRAG,
          collide: true,
        },
        burstSeed(seed),
      );
    },
    emitFoam(position, count, flowDirection, flowSpeed, seed) {
      // A fixed angle (the flow's heading) and a radial speed range.
      const heading = Math.atan2(flowDirection.z, flowDirection.x);
      const reach = Math.hypot(flowDirection.x, flowDirection.z) * flowSpeed;
      splash.field.emit(
        {
          count,
          origin: [position.x, position.y, position.z],
          offsetMin: [-1, 0, -1],
          offsetMax: [1, 0, 1],
          angle: [heading, heading],
          radialSpeed: [reach * 0.5, reach],
          life: [2, 4],
          size: [0.5, 1],
          bob: FOAM_BOB,
        },
        burstSeed(seed),
      );
    },
    emitMist(position, count, seed) {
      mist.field.emit(
        {
          count,
          origin: [position.x, position.y, position.z],
          offsetMin: [-1, 0.3, -1.5],
          offsetMax: [1, 0.3, 1.5],
          radialSpeed: [0, 0.35],
          upSpeed: [0.5, 1],
          life: [0.8, 1.4],
          size: [0.5, 1],
          rotation: [0, Math.PI],
          spin: [0.5, 0.5],
        },
        burstSeed(seed),
      );
    },
    step(renderer, dt, waterLevel, withMist) {
      splash.field.step(renderer, { dt, waterY: waterLevel });
      mist.mesh.visible = withMist;
      if (withMist) mist.field.step(renderer, { dt, waterY: waterLevel });
    },
    reset() {
      splash.field.reset();
      mist.field.reset();
    },
    dispose() {
      splash.dispose();
      mist.dispose();
    },
  };
}

// ── WaterfallParticles ───────────────────────────────────────────────────────

export interface WaterfallChuteShape {
  width: number;
  height: number;
  depth: number;
  fanSpreadRad: number;
}

export interface WaterfallSpray {
  readonly mesh: THREE.Mesh;
  /**
   * Step `count` droplets. The first step fills every slot; after it, slots
   * past `count` hold still and take up
   * where they were when the count grows back. `drift` (field-local x / z, m/s)
   * carries the whole sheet: the river's velocity at the lip.
   */
  step(
    renderer: ComputeCapableRenderer,
    dt: number,
    count: number,
    fade: number,
    drift?: { x: number; z: number },
  ): void;
  /** Droplet size multiplier (a denser sheet's droplets are smaller). */
  setDropletScale(scale: number): void;
  dispose(): void;
}

export function createWaterfallSpray(capacity: number, chute: WaterfallChuteShape, seed: number): WaterfallSpray {
  const layer = meshLayer(capacity, new THREE.PlaneGeometry(0.8, 0.8), {
    shading: 'standard',
    parameters: {
      color: '#e0f7fa',
      transparent: true,
      opacity: 0.6,
      roughness: 0.1,
      emissive: '#aaddff',
      emissiveIntensity: 0.5,
      side: THREE.DoubleSide,
    },
    spinAxis: 'x',
    sizeOverLife: 'constant',
  });
  const { width, height, depth, fanSpreadRad } = chute;
  // The chute: x / z across the footprint, y up the drop, falling
  // at 12–30 m/s (0.2–0.5 m per 60 Hz frame); a fan throws them out in x and z.
  layer.field.emit(
    {
      count: layer.field.capacity,
      origin: [0, 0, 0],
      offsetMin: [-width / 2, 0, -depth / 2],
      offsetMax: [width / 2, height, depth / 2],
      angle: [Math.PI / 2 - fanSpreadRad / 2, Math.PI / 2 + fanSpreadRad / 2],
      radialSpeed: fanSpreadRad > 0 ? [12, 30] : [0, 0],
      radialScale: [1.5, 0.3],
      upSpeed: [-30, -12],
      life: [IMMORTAL_LIFE, IMMORTAL_LIFE],
      size: [0.5, 1],
      rotation: [0, Math.PI * 2],
      spin: [-8, 8],
    },
    burstSeed(seed),
  );
  let filled = false;
  let frame = burstSeed(seed * 0.5 + 0.25);
  let dropletScale = 1;
  const shape = { width, height, depth, driftX: 0, driftZ: 0 };

  return {
    mesh: layer.mesh,
    setDropletScale(scale) {
      dropletScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    },
    step(renderer, dt, count, fade, drift) {
      const n = Math.max(0, Math.min(layer.field.capacity, Math.floor(count)));
      layer.material.opacity = 0.6 * fade;
      layer.material.userData.uniforms.sizeScale.value = fade * dropletScale;
      shape.driftX = drift?.x ?? 0;
      shape.driftZ = drift?.z ?? 0;
      layer.geometry.instanceCount = n;
      frame = (frame + 1) & 0xffffff;
      layer.field.step(renderer, {
        dt,
        frameSeed: frame,
        activeLimit: filled ? n : layer.field.capacity,
        chute: shape,
      });
      filled = true;
    },
    dispose() {
      layer.dispose();
    },
  };
}

// ── Field spray (VisualWaterField, #595 C B.3) ───────────────────────────────

/** Where spray candidates are thrown: a box over the field's window, at the water plane. */
export interface FieldSprayArea {
  x: number;
  z: number;
  waterY: number;
  halfX: number;
  halfZ: number;
  /** The current the mist drifts with (m/s, world x / z). */
  flowX: number;
  flowZ: number;
}

export interface FieldSprayGpu {
  readonly mesh: THREE.Mesh;
  readonly capacity: number;
  /**
   * `count` candidates over `area`. Each survives its spawn only with
   * probability smoothstep(lo, hi, spray) at its texel of the step's gate.
   */
  emit(area: FieldSprayArea, count: number, seed: number): void;
  /** Step with the field's current texture as the gate (null: every candidate dies). */
  step(renderer: ComputeCapableRenderer, dt: number, gate: ParticleGateTexture | null): void;
  /** Every particle gone, the compiled kernel and material kept. */
  reset(): void;
  dispose(): void;
}

/** Wall spray and mist puffs: lift, a slow spin, carried a little by the current. */
export function createFieldSprayGpu(capacity: number): FieldSprayGpu {
  const layer = meshLayer(
    capacity,
    new THREE.PlaneGeometry(0.45, 0.45),
    {
      shading: 'basic',
      // forceSinglePass: a transparent DoubleSide material otherwise draws twice
      // per pass (back faces, then front); faint flat puffs need no ordering.
      parameters: {
        color: '#f4fbff',
        transparent: true,
        opacity: 0.32,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        depthWrite: false,
      },
      spinAxis: 'z',
      sizeOverLife: 'halfFade',
    },
    { gated: true },
  );
  return {
    mesh: layer.mesh,
    capacity: layer.field.capacity,
    emit(area, count, seed) {
      const n = Math.floor(count);
      if (n < 1) return;
      layer.field.emit(
        {
          count: n,
          origin: [area.x, area.waterY, area.z],
          offsetMin: [-area.halfX, 0.05, -area.halfZ],
          offsetMax: [area.halfX, 0.35, area.halfZ],
          velocity: [area.flowX * 0.6, 0, area.flowZ * 0.6],
          radialSpeed: [0, 0.5],
          upSpeed: [0.8, 2.2],
          life: [0.7, 1.5],
          size: [0.5, 1.2],
          rotation: [0, Math.PI],
          spin: [-0.6, 0.6],
          gravity: -1.2,
          drag: 0.9,
          gated: true,
        },
        burstSeed(seed),
      );
    },
    step(renderer, dt, gate) {
      layer.field.step(renderer, { dt, gate });
    },
    reset() {
      layer.field.reset();
    },
    dispose() {
      layer.dispose();
    },
  };
}

// ── PillarDustVFX ────────────────────────────────────────────────────────────

export interface DustGpu {
  readonly mesh: THREE.Mesh;
  /** `spawnDustBurst`: an even ring of dust thrown up and out from `point`. */
  emit(point: Vec, count: number, gravity: number, seed: number): void;
  step(renderer: ComputeCapableRenderer, dt: number): void;
  dispose(): void;
}

export function createDustGpu(capacity: number, color: THREE.ColorRepresentation): DustGpu {
  const layer = meshLayer(capacity, new THREE.BoxGeometry(0.12, 0.12, 0.12), {
    shading: 'basic',
    parameters: { color, transparent: true, opacity: 0.75, depthWrite: false },
    spinAxis: null,
    sizeOverLife: 'shrink',
  });
  return {
    mesh: layer.mesh,
    emit(point, count, gravity, seed) {
      layer.field.emit(
        {
          count,
          origin: [point.x, point.y, point.z],
          offsetMin: [-0.6, 0, -0.6],
          offsetMax: [0.6, 0.6, 0.6],
          angleMode: 'even',
          radialSpeed: [1.5, 4],
          upSpeed: [2, 5],
          life: [0.6, 1.4],
          size: [0.25, 0.6],
          gravity,
        },
        burstSeed(seed),
      );
    },
    step(renderer, dt) {
      layer.field.step(renderer, { dt });
    },
    dispose() {
      layer.dispose();
    },
  };
}
