/**
 * particleParity — the GPU particle kernel vs its CPU reference (#595 A.1).
 *
 * Builds `createParticleField` on three's node renderer — native WebGPU and
 * the WebGL2 backend (transform feedback) — steps it through fixed scenarios,
 * reads the four planes back and compares them slot for slot with
 * `stepParticleFieldReference` fed the same bursts. It also draws every
 * `particleDraw.ts` material over a stepped field, so a material that fails to
 * build on a backend fails here instead of in the game.
 *
 * Needs a GPU device, so it runs in a browser: `pnpm test:particle-compute`
 * (verification/particle_compute_parity.mjs) serves
 * verification/particle_compute_parity.html in headless Chromium (SwiftShader).
 * Never imported by the game.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createParticleField, type ParticleField } from './particleCompute';
import {
  createComputeMeshMaterial,
  createComputeRainSplashMaterial,
  createFieldGeometry,
  createFieldMesh,
  createFieldSpriteGeometry,
} from './particleDraw';
import {
  IMMORTAL_LIFE,
  MAX_BURSTS_PER_STEP,
  PARTICLE_PLANES,
  ParticleBurstQueue,
  ParticleRing,
  createParticleFieldState,
  dragFromPerFrameDamp,
  stepParticleFieldReference,
  type ParticleBurst,
  type ParticleFieldState,
  type ParticleStepParams,
} from './particleBursts';

/** Largest |gpu − cpu| allowed on any float of a slot that did not diverge. */
export const PARTICLE_PARITY_TOLERANCE = 2e-3;
/**
 * Slots allowed to diverge outright: a chute / water-plane / old-age test that
 * lands on the other side of its threshold by an ulp on one side sends that
 * slot down a different branch. Rare by construction; never systematic.
 */
const MAX_DIVERGED_FRACTION = 0.01;

export interface ParticleParityResult {
  backend: string;
  name: string;
  ok: boolean;
  maxDiff: number;
  diverged: number;
  detail: string;
}

type Backend = 'webgpu' | 'webgl2';

interface Scenario {
  name: string;
  capacity: number;
  steps: number;
  /** Bursts emitted before step `n`. */
  bursts: (step: number) => ParticleBurst[];
  params: (step: number) => Omit<ParticleStepParams, 'dt'>;
}

const SPLASH_DRAG = dragFromPerFrameDamp(0.98);

const splashArc = (x: number, z: number, count: number): ParticleBurst => ({
  count,
  origin: [x, 0.5, z],
  angleMode: 'even',
  radialSpeed: [2, 5],
  upSpeed: [3, 5],
  life: [0.5, 1],
  size: [0.3, 0.7],
  spin: [-5, 5],
  gravity: -9.8,
  drag: SPLASH_DRAG,
  collide: true,
});

const SCENARIOS: Scenario[] = [
  {
    name: 'splash arcs, foam and mist (emit / integrate / collide / die)',
    capacity: 1024,
    steps: 90,
    bursts: (step) => {
      if (step === 0) return [splashArc(0, 0, 40), splashArc(3, -2, 24)];
      if (step === 20) {
        return [
          {
            count: 30,
            origin: [1, 0.5, -1],
            offsetMin: [-1, 0, -1],
            offsetMax: [1, 0, 1],
            velocity: [0, 0, -2.5],
            life: [2, 4],
            size: [0.5, 1],
            bob: 0.05,
          },
          {
            count: 12,
            origin: [0, 1, 0],
            offsetMin: [-1, 0.3, -1.5],
            offsetMax: [1, 0.3, 1.5],
            radialSpeed: [0, 0.35],
            upSpeed: [0.5, 1],
            life: [0.8, 1.4],
            size: [0.5, 1],
            rotation: [0, Math.PI],
            spin: [0.5, 0.5],
          },
        ];
      }
      if (step === 45) return Array.from({ length: MAX_BURSTS_PER_STEP + 3 }, (_, i) => splashArc(i, -i, 9));
      return [];
    },
    params: (step) => ({ frameSeed: step * 7919, activeLimit: 1024, waterY: 0.5, chute: null }),
  },
  {
    name: 'waterfall chute (immortal, recycle, active limit)',
    capacity: 2048,
    steps: 150,
    bursts: (step) =>
      step === 0
        ? [
            {
              count: 2048,
              origin: [0, 0, 0],
              offsetMin: [-7.5, 0, -2.5],
              offsetMax: [7.5, 25, 2.5],
              angle: [Math.PI / 2 - 0.3, Math.PI / 2 + 0.3],
              radialSpeed: [12, 30],
              radialScale: [1.5, 0.3],
              upSpeed: [-30, -12],
              life: [IMMORTAL_LIFE, IMMORTAL_LIFE],
              size: [0.5, 1],
              rotation: [0, Math.PI * 2],
              spin: [-8, 8],
            },
          ]
        : [],
    params: (step) => ({
      frameSeed: 0x51ed + step,
      activeLimit: step < 75 ? 2048 : 1300,
      waterY: -1e9,
      chute: { width: 15, height: 25, depth: 5 },
    }),
  },
  {
    name: 'ring wrap (bursts larger than the field, overlapping slots)',
    capacity: 256,
    steps: 40,
    bursts: (step) =>
      step % 5 === 0
        ? [
            { ...splashArc(step, 0, 200), collide: false },
            { count: 300, origin: [0, 2, 0], offsetMin: [-1, -1, -1], offsetMax: [1, 1, 1], life: [0.2, 0.6], size: [1, 2], gravity: -6 },
          ]
        : [],
    params: (step) => ({ frameSeed: step, activeLimit: 256, waterY: -1e9, chute: null }),
  },
];

function compare(
  gpu: Record<string, Float32Array>,
  cpu: ParticleFieldState,
  capacity: number,
): { maxDiff: number; diverged: number } {
  let maxDiff = 0;
  let diverged = 0;
  for (let slot = 0; slot < capacity; slot += 1) {
    let slotDiff = 0;
    for (const plane of PARTICLE_PLANES) {
      for (let c = 0; c < 4; c += 1) {
        const a = gpu[plane][slot * 4 + c];
        const b = cpu[plane][slot * 4 + c];
        // Relative past 1 (positions tens of metres out, immortal ages).
        const d = Math.abs(a - b) / Math.max(1, Math.abs(b));
        slotDiff = Math.max(slotDiff, Number.isFinite(d) ? d : Infinity);
      }
    }
    if (slotDiff > PARTICLE_PARITY_TOLERANCE) diverged += 1;
    else maxDiff = Math.max(maxDiff, slotDiff);
  }
  return { maxDiff, diverged };
}

async function readPlanes(renderer: WebGPURenderer, field: ParticleField): Promise<Record<string, Float32Array>> {
  const out: Record<string, Float32Array> = {};
  for (const plane of PARTICLE_PLANES) {
    const buffer = await renderer.getArrayBufferAsync(field[plane].value);
    out[plane] = new Float32Array(buffer.slice(0, field.capacity * 16));
  }
  return out;
}

async function runScenario(renderer: WebGPURenderer, scenario: Scenario): Promise<{ maxDiff: number; diverged: number }> {
  const field = createParticleField(scenario.capacity);
  const ring = new ParticleRing(scenario.capacity);
  const queue = new ParticleBurstQueue(ring);
  const cpu = createParticleFieldState(scenario.capacity);
  const dt = 1 / 60;
  try {
    for (let step = 0; step < scenario.steps; step += 1) {
      const bursts = scenario.bursts(step);
      bursts.forEach((burst, i) => {
        const seed = (step * 131 + i * 17 + 1) & 0xffffff;
        field.emit(burst, seed);
        queue.push(burst, seed);
      });
      const params = { ...scenario.params(step), dt };
      field.step(renderer, params);
      const n = queue.pack(Math.max(1, params.activeLimit));
      stepParticleFieldReference(cpu, scenario.capacity, queue.packed, n, params);
    }
    const gpu = await readPlanes(renderer, field);
    return compare(gpu, cpu, scenario.capacity);
  } finally {
    field.dispose();
  }
}

/**
 * Every draw material over a stepped field, each drawn alone into a small
 * target: it must build and put pixels on screen. Throws otherwise.
 */
async function drawSmoke(renderer: WebGPURenderer): Promise<string> {
  const field = createParticleField(512);
  field.emit(splashArc(0, -4, 128), 3);
  field.emit({ ...splashArc(0, -4, 64), collide: false, size: [2, 3], life: [5, 5], gravity: 0, upSpeed: [0, 0] }, 4);
  for (let i = 0; i < 4; i += 1) field.step(renderer, { dt: 1 / 60, waterY: -100 });

  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(0, 1, 2);
  camera.lookAt(0, 0.5, -4);
  const box = new THREE.BoxGeometry(0.15, 0.15, 0.15);
  const plane = new THREE.PlaneGeometry(0.8, 0.8);
  const rain = createComputeRainSplashMaterial(field);
  rain.userData.uniforms.globalAlpha.value = 1;
  const cases: Array<[string, THREE.InstancedBufferGeometry, THREE.Material]> = [
    ['splash', createFieldGeometry(box, field.capacity), createComputeMeshMaterial(field, { shading: 'basic', parameters: { color: '#ffffff', transparent: true, opacity: 0.9 }, spinAxis: 'y', sizeOverLife: 'popShrink' })],
    ['mist', createFieldGeometry(plane, field.capacity), createComputeMeshMaterial(field, { shading: 'basic', parameters: { color: '#ffffff', transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false }, spinAxis: 'z', sizeOverLife: 'halfFade' })],
    ['waterfall', createFieldGeometry(plane, field.capacity), createComputeMeshMaterial(field, { shading: 'standard', parameters: { color: '#e0f7fa', transparent: true, opacity: 0.6, roughness: 0.1, emissive: '#aaddff', emissiveIntensity: 0.5, side: THREE.DoubleSide }, spinAxis: 'x', sizeOverLife: 'constant' })],
    ['dust', createFieldGeometry(box, field.capacity), createComputeMeshMaterial(field, { shading: 'basic', parameters: { color: '#9a7a5a', transparent: true, opacity: 0.75, depthWrite: false }, spinAxis: null, sizeOverLife: 'shrink' })],
    ['rain splash', createFieldSpriteGeometry(field.capacity), rain],
  ];
  const size = 64;
  const target = new THREE.RenderTarget(size, size, { type: THREE.UnsignedByteType });
  const lit: string[] = [];
  try {
    for (const [name, geometry, material] of cases) {
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 1));
      scene.add(createFieldMesh(geometry, material));
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size)) as Uint8Array;
      let covered = 0;
      for (let p = 0; p < pixels.length; p += 4) if (pixels[p] + pixels[p + 1] + pixels[p + 2] > 24) covered += 1;
      if (covered === 0) throw new Error(`${name}: drew no pixels`);
      lit.push(`${name} ${covered}px`);
    }
  } finally {
    target.dispose();
    for (const [, geometry, material] of cases) {
      geometry.dispose();
      material.dispose();
    }
    box.dispose();
    plane.dispose();
    field.dispose();
  }
  return lit.join(', ');
}

export async function runParticleParitySuite(backends: Backend[] = ['webgpu', 'webgl2']): Promise<ParticleParityResult[]> {
  const results: ParticleParityResult[] = [];
  for (const backend of backends) {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const renderer = new WebGPURenderer({ canvas, forceWebGL: backend === 'webgl2', antialias: false });
    try {
      await renderer.init();
      const actual = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';
      if (actual !== backend) {
        results.push({ backend, name: 'backend', ok: false, maxDiff: NaN, diverged: 0, detail: `asked for ${backend}, got ${actual}` });
        continue;
      }
      for (const scenario of SCENARIOS) {
        try {
          const { maxDiff, diverged } = await runScenario(renderer, scenario);
          const ok = diverged <= Math.floor(scenario.capacity * MAX_DIVERGED_FRACTION);
          results.push({
            backend,
            name: scenario.name,
            ok,
            maxDiff,
            diverged,
            detail: `${scenario.capacity} slots × ${scenario.steps} steps, ${diverged} diverged`,
          });
        } catch (error) {
          results.push({ backend, name: scenario.name, ok: false, maxDiff: NaN, diverged: 0, detail: String(error) });
        }
      }
      try {
        const detail = await drawSmoke(renderer);
        results.push({ backend, name: 'draw materials', ok: true, maxDiff: 0, diverged: 0, detail });
      } catch (error) {
        results.push({ backend, name: 'draw materials', ok: false, maxDiff: NaN, diverged: 0, detail: String(error) });
      }
    } finally {
      renderer.dispose();
    }
  }
  return results;
}
