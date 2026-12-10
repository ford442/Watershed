/**
 * waterFieldParity — the visual water field's GPU kernel vs its CPU reference (#595 C).
 *
 * Runs `createWaterField` on three's node renderer — the compute driver on
 * native WebGPU, the fragment ping-pong on both backends — through fixed
 * scenarios forced by a synthetic SWE frame (a current around a rock, a bank,
 * a hydraulic jump), with window scrolls and rain impulses, reads the state
 * back and compares it texel for texel with `stepWaterFieldReference`.
 *
 * Tolerance (RENDERER.md, *Visual water field*): the state is stored in half
 * floats, so a GPU sum that fused into an FMA, or a half store that flushed a
 * denormal, can land one half ulp away from the CPU's, and the wave operator
 * carries that difference on. Per texel, |Δh| and |Δh_prev| ≤ 2e-3 m,
 * |Δfoam| ≤ 1e-2, and |Δspray| ≤ 2e-2 · max(1, |spray|); at most 0.5 % of
 * texels may exceed it (a dry / wet or foam-clamp test landing the other side
 * of its threshold).
 *
 * Each forced scenario then gates a spray field on the texture the driver
 * produced (`createFieldSprayGpu`'s path, B.3): the particle kernel's texel
 * reads of a storage texture / render target must pick the texels the CPU
 * gate picks from the reference state. At most 1 % of slots may differ (a
 * spawn landing on a texel or ramp edge by an ulp).
 *
 * Driven by `particleParity.ts` (`pnpm test:particle-compute`). Never imported by the game.
 */
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { createParticleField } from './particleCompute';
import {
  ParticleBurstQueue,
  ParticleRing,
  createParticleFieldState,
  stepParticleFieldReference,
  type ParticleBurst,
  type ParticleGateValues,
} from './particleBursts';
import { createWaterField, type WaterField, type WaterFieldRenderer } from './waterField';
import {
  WATER_FIELD,
  WaterFieldImpulseQueue,
  decodeHalfFloats,
  toHalfBits,
  type WaterFieldDriver,
  type WaterFieldForcing,
  type WaterFieldStepInput,
} from './waterFieldCore';
import { stepWaterFieldReference } from './waterFieldReference';

export const FIELD_TOLERANCE = { h: 2e-3, foam: 1e-2, spray: 2e-2 } as const;
const MAX_DIVERGED_FRACTION = 0.005;

export interface FieldParityResult {
  name: string;
  ok: boolean;
  maxDiff: number;
  diverged: number;
  detail: string;
}

interface FieldScenario {
  name: string;
  size: number;
  cellSize: number;
  steps: number;
  /** Window origin cell at step n (a scroll is the difference to step n − 1). */
  origin: (step: number) => [number, number];
  impulses: (step: number) => Array<[number, number, number, number]>;
  swe: boolean;
}

/** A synthetic SWE frame: (u, w, depth, div) half floats, a current bending round a rock. */
function syntheticSwe(): { forcing: WaterFieldForcing; texture: THREE.DataTexture } {
  const width = 24;
  const height = 20;
  const cellSize = 0.5;
  const originX = -3;
  const originZ = -8;
  const bits = new Uint16Array(width * height * 4);
  for (let z = 0; z < height; z += 1) {
    for (let x = 0; x < width; x += 1) {
      const wx = originX + x * cellSize;
      const wz = originZ + z * cellSize;
      const rx = wx - 3;
      const rz = wz + 3;
      const r2 = rx * rx + rz * rz;
      const o = (z * width + x) * 4;
      // A rock (dry) at (3, −3), a dry bank past x = 9.
      const dry = r2 < 1.1 || wx > 9;
      const bank = Math.max(0, Math.min(1, (9 - wx) / 1.5));
      const swirl = r2 < 9 ? 1 - r2 / 9 : 0;
      const u = dry ? 0 : 0.4 + 0.8 * Math.sin(wz * 0.7) + rz * swirl * 1.5;
      const w = dry ? 0 : -2.6 - 1.2 * Math.cos(wx * 0.5) - rx * swirl * 1.5;
      const depth = dry ? 0 : 0.03 + bank * 0.9;
      const div = dry ? 0 : 0.9 * Math.sin(wx * 0.9 + wz * 0.4);
      bits[o] = toHalfBits(u);
      bits[o + 1] = toHalfBits(w);
      bits[o + 2] = toHalfBits(depth);
      bits[o + 3] = toHalfBits(div);
    }
  }
  const texture = new THREE.DataTexture(bits, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.needsUpdate = true;
  return {
    forcing: { data: decodeHalfFloats(bits), width, height, originX, originZ, cellSize },
    texture,
  };
}

const SCENARIOS: FieldScenario[] = [
  {
    name: 'field: current round a rock, bank, jump, rain rings, scrolls',
    size: 96,
    cellSize: 0.125,
    steps: 72,
    // The window drifts downstream (−z) a cell every 6 steps and sideways once.
    origin: (step) => [-40 + (step >= 40 ? 1 : 0), -60 - Math.floor(step / 6)],
    impulses: (step) =>
      step % 4 === 0
        ? [
            [-1 + (step % 7) * 0.6, -4 - (step % 5) * 0.5, 0.3, -0.02],
            [2 - (step % 3), -7 + (step % 4) * 0.4, 0.2, -0.015],
          ]
        : [],
    swe: true,
  },
  {
    name: 'field: no SWE frame (mean flow, still water), window jump',
    size: 64,
    cellSize: 0.25,
    steps: 40,
    origin: (step) => (step < 20 ? [-32, -32] : [-28, -100]),
    impulses: (step) => (step === 3 ? [[0, -2, 0.6, -0.05]] : []),
    swe: false,
  },
];

function compare(gpu: Float32Array, cpu: Float32Array, count: number): { maxDiff: number; diverged: number } {
  let maxDiff = 0;
  let diverged = 0;
  for (let t = 0; t < count; t += 1) {
    const o = t * 4;
    const dh = Math.max(Math.abs(gpu[o] - cpu[o]), Math.abs(gpu[o + 1] - cpu[o + 1])) / FIELD_TOLERANCE.h;
    const df = Math.abs(gpu[o + 2] - cpu[o + 2]) / FIELD_TOLERANCE.foam;
    const ds = Math.abs(gpu[o + 3] - cpu[o + 3]) / (FIELD_TOLERANCE.spray * Math.max(1, Math.abs(cpu[o + 3])));
    const worst = Math.max(dh, df, ds);
    if (!(worst <= 1)) diverged += 1;
    else maxDiff = Math.max(maxDiff, worst);
  }
  return { maxDiff, diverged };
}

const GATED_CAPACITY = 4096;
const GATED_STEPS = 12;

/**
 * Spray candidates over the whole window gated on `field.texture` (GPU) and
 * on the reference state's spray channel (CPU): slots whose alive state or
 * position differ, and how many are alive.
 */
async function gatedSprayCheck(
  renderer: WebGPURenderer,
  field: WaterField,
  cpuState: Float32Array,
  gate: Omit<ParticleGateValues, 'spray'>,
): Promise<{ mismatched: number; alive: number }> {
  const spray = new Float32Array(gate.size * gate.size);
  for (let t = 0; t < spray.length; t += 1) spray[t] = cpuState[t * 4 + 3];
  const values: ParticleGateValues = { ...gate, spray };
  const particles = createParticleField(GATED_CAPACITY, { gated: true });
  const queue = new ParticleBurstQueue(new ParticleRing(GATED_CAPACITY));
  const cpu = createParticleFieldState(GATED_CAPACITY);
  const span = gate.size * gate.cellSize;
  const burst: ParticleBurst = {
    count: 320,
    origin: [gate.originX + span / 2, 0, gate.originZ + span / 2],
    offsetMin: [-span / 2, 0, -span / 2],
    offsetMax: [span / 2, 0.3, span / 2],
    upSpeed: [0.8, 2],
    life: [1, 2],
    size: [0.5, 1],
    gravity: -1.2,
    gated: true,
  };
  try {
    for (let step = 0; step < GATED_STEPS; step += 1) {
      const seed = 0x3c1 + step * 97;
      particles.emit(burst, seed);
      queue.push(burst, seed);
      const params = { dt: 1 / 60, frameSeed: step, activeLimit: GATED_CAPACITY, waterY: -1e9, chute: null };
      particles.step(renderer, { ...params, gate: { ...gate, texture: field.texture } });
      const n = queue.pack(GATED_CAPACITY);
      stepParticleFieldReference(cpu, GATED_CAPACITY, queue.packed, n, params, values);
    }
    const gpu = new Float32Array((await renderer.getArrayBufferAsync(particles.posAge.value)).slice(0, GATED_CAPACITY * 16));
    let mismatched = 0;
    let alive = 0;
    for (let slot = 0; slot < GATED_CAPACITY; slot += 1) {
      const o = slot * 4;
      const cpuAlive = cpu.posAge[o + 3] >= 0;
      if (cpuAlive) alive += 1;
      const near = Math.max(...[0, 1, 2].map((c) => Math.abs(gpu[o + c] - cpu.posAge[o + c]))) <= 2e-3;
      if (cpuAlive !== gpu[o + 3] >= 0 || (cpuAlive && !near)) mismatched += 1;
    }
    return { mismatched, alive };
  } finally {
    particles.dispose();
  }
}

async function runScenario(
  renderer: WebGPURenderer,
  driver: WaterFieldDriver,
  scenario: FieldScenario,
): Promise<FieldParityResult> {
  const { size, cellSize } = scenario;
  const field = createWaterField(size, driver);
  const swe = scenario.swe ? syntheticSwe() : null;
  const queue = new WaterFieldImpulseQueue();
  let cpu = new Float32Array(size * size * 4);
  let scratch = new Float32Array(size * size * 4);
  let [prevX, prevZ] = scenario.origin(0);
  let rms = 0;
  try {
    for (let step = 0; step < scenario.steps; step += 1) {
      const [ox, oz] = scenario.origin(step);
      for (const [x, z, r, a] of scenario.impulses(step)) queue.push(x, z, r, a);
      const impulseCount = queue.pack();
      const input: WaterFieldStepInput = {
        size,
        cellSize,
        originCellX: ox,
        originCellZ: oz,
        shiftX: prevX - ox,
        shiftZ: prevZ - oz,
        dt: 1 / 60,
        step: 0x9e37 + step * 31,
        swe: swe?.forcing ?? null,
        flowX: 0.3,
        flowZ: -1.8,
        impulses: queue.packed,
        impulseCount,
      };
      field.step(renderer as unknown as WaterFieldRenderer, input, swe?.texture ?? null);
      stepWaterFieldReference(cpu, scratch, input);
      [cpu, scratch] = [scratch, cpu];
      prevX = ox;
      prevZ = oz;
    }
    const gpu = await field.read(renderer as unknown as WaterFieldRenderer);
    const { maxDiff, diverged } = compare(gpu, cpu, size * size);
    let foamCells = 0;
    for (let t = 0; t < size * size; t += 1) {
      rms += cpu[t * 4] * cpu[t * 4];
      if (cpu[t * 4 + 2] > 0.05) foamCells += 1;
    }
    rms = Math.sqrt(rms / (size * size));
    // A scenario that leaves the field flat would pass while testing nothing.
    const live = rms > 1e-4 && (!scenario.swe || foamCells > 0);
    let ok = live && diverged <= Math.floor(size * size * MAX_DIVERGED_FRACTION);
    let gated = '';
    if (scenario.swe) {
      const [ox, oz] = scenario.origin(scenario.steps - 1);
      const check = await gatedSprayCheck(renderer, field, cpu, {
        originX: ox * cellSize,
        originZ: oz * cellSize,
        cellSize,
        size,
        lo: WATER_FIELD.SPRAY_GATE_LO,
        hi: WATER_FIELD.SPRAY_GATE_HI,
      });
      ok = ok && check.alive > 0 && check.mismatched <= Math.floor(GATED_CAPACITY * 0.01);
      gated = `; gated spray ${check.alive} alive, ${check.mismatched} mismatched`;
    }
    return {
      name: `${scenario.name} [${driver}]`,
      ok,
      maxDiff,
      diverged,
      detail: `${size}² × ${scenario.steps} steps, ${diverged} diverged, h rms ${rms.toExponential(2)} m, ${foamCells} foam texels${gated}${live ? '' : ' — FLAT: the scenario exercised nothing'}`,
    };
  } finally {
    field.dispose();
    swe?.texture.dispose();
  }
}

/** Every field scenario on `renderer`: the fragment driver always, compute on native WebGPU. */
export async function runWaterFieldParity(renderer: WebGPURenderer, nativeWebGPU: boolean): Promise<FieldParityResult[]> {
  const drivers: WaterFieldDriver[] = nativeWebGPU ? ['compute', 'fragment'] : ['fragment'];
  const results: FieldParityResult[] = [];
  for (const driver of drivers) {
    for (const scenario of SCENARIOS) {
      try {
        results.push(await runScenario(renderer, driver, scenario));
      } catch (error) {
        results.push({ name: `${scenario.name} [${driver}]`, ok: false, maxDiff: NaN, diverged: 0, detail: String(error) });
      }
    }
  }
  return results;
}
