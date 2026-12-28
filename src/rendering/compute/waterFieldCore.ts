/**
 * waterFieldCore.ts — the CPU half of the visual water field (#595 C).
 *
 * The field (`waterField.ts`) is a fine height / foam grid in a window that
 * follows the camera, stepped on the GPU: a TSL compute kernel over two
 * storage textures on native WebGPU, a fragment-shader ping-pong between two
 * render targets on the WebGL2 backend. The deterministic WASM SWE forces it
 * (the `sweFlowMap` texture the water already samples); nothing reads it back,
 * so no gameplay number can depend on it.
 *
 * This module is three-free and holds what both sides must agree on:
 *
 * - the tuning (`WATER_FIELD`) and the per-preset budgets (A.4);
 * - the per-step uniform values, derived once here in f32 so the GPU never
 *   computes an `exp` or a division the CPU twin would round differently;
 * - the impulse queue (rain rings, B.2);
 * - and, in `waterFieldReference.ts`, `stepWaterFieldReference` — the kernel
 *   in TypeScript, op for op, which `pnpm test:particle-compute` compares with
 *   both GPU drivers.
 *
 * ## State (one RGBA16F texel per cell)
 *
 * | channel | meaning |
 * |---|---|
 * | r | h — surface height about the SWE surface (m) |
 * | g | h one step earlier (Verlet) |
 * | b | foam coverage, 0–1 |
 * | a | spray potential: \|∇·v\| (1/s), the SWE's divergence plus the waves' |
 *
 * ## One step, per cell
 *
 * 1. Forcing: the SWE `(u, w, depth, div)` at the cell centre (bilinear over
 *    texel loads); outside the SWE window, the host's mean flow over still water.
 * 2. A dry cell (rock, bank) is a wall: its state is zero, which the wave
 *    operator reflects from — chop wraps around rocks.
 * 3. Wave, then advection: the four texels around the cell's back-traced
 *    position (semi-Lagrangian along the SWE velocity, plus the window's
 *    whole-cell scroll) each take one Verlet step of the damped wave equation,
 *    and the result is their bilinear blend. Both operators are stable on
 *    their own, so their split is.
 * 4. Chop: block-correlated noise, keyed on the world cell lattice and the
 *    step counter, injected where the flow is fast or diverging.
 * 5. Impulses: ring dents (rain hits) as `(1 − d²/r²)²` bumps.
 * 6. Foam: advected with the waves, compressed where the flow converges (it
 *    piles up in eddies behind rocks), decays, and rises at the wet/dry
 *    contour, at hydraulic jumps and where the waves steepen.
 * 7. Spray potential: |SWE div − (∂h/∂t)/H| — what wall spray and mist gate on.
 *
 * The field steps once per SWE frame that reaches the renderer (`version`),
 * with the SWE's fixed step interval as dt, so for a given sequence of SWE
 * frames it is the same field every time.
 */
import { WATER_SHADER } from '../../constants/game';
import type { QualityPreset } from '../../systems/session/sessionStore';
import { SWE_DRY_DEPTH } from '../../systems/water/sampleSWEFlow';
import { advanceSweWindow, type SweWindow, type SweWindowStep } from '../../systems/water/sweScroll';
import { pcgHash } from './particleBursts';

/** Floats per field texel (RGBA). */
export const FIELD_TEXEL_STRIDE = 4;

/** Ring dents one step applies; more wait for the next step. */
export const MAX_FIELD_IMPULSES = 32;

/**
 * World cell lattice offset for the chop hash: the hash takes unsigned cells,
 * so every window origin within ±2^20 cells of the world origin (65 km at the
 * finest cell) hashes as a positive integer, the same on every backend.
 */
export const FIELD_CELL_OFFSET = 1 << 20;

/** Cells at each window border over which the sponge ramps in. A power of two. */
const SPONGE_CELLS = 16;

/** Largest stored spray potential (1/s); keeps a blown-up cell inside half range. */
export const FIELD_SPRAY_MAX = 1000;

/** Tuning, all SI. */
export const WATER_FIELD = {
  /** Phase speed of the field's ripples (m/s). */
  WAVE_SPEED: 1.1,
  /** Velocity damping rate of the waves (1/s). */
  WAVE_DAMPING: 0.6,
  /** Equivalent depth the waves' divergence is taken over (m). */
  WAVE_DEPTH: 0.25,
  /** Per-step multiplier at the very edge of the window (the sponge). */
  SPONGE_MIN: 0.85,
  /** Height injected per second at full turbulence (m/s). */
  CHOP_RATE: 0.09,
  /** Flow speed where chop starts / is full (m/s). */
  CHOP_SPEED_LO: 0.5,
  CHOP_SPEED_HI: 4,
  /** Extra turbulence per 1/s of |SWE divergence|, capped at 1. */
  CHOP_DIV: 0.6,
  /** Foam half-life driver: coverage decays as exp(−t / FOAM_LIFE) (s). */
  FOAM_LIFE: 2.5,
  /** Foam rates (coverage per second) at full source. */
  FOAM_BANK_RATE: 1.4,
  FOAM_JUMP_RATE: 1.8,
  FOAM_CAP_RATE: 2.2,
  /** Wave slope where whitecap foam starts / is full. */
  FOAM_CAP_SLOPE_LO: 0.22,
  FOAM_CAP_SLOPE_HI: 0.55,
  /** Per-step bound on foam compression by converging flow (and its inverse). */
  FOAM_COMPRESS_MAX: 1.1,
  /** Depth used outside the SWE window (m): still water, never dry. */
  STILL_DEPTH: 1,
  /** How far ahead of the camera the window centres, as a fraction of its span. */
  LEAD: 0.3,
  /**
   * Spray potential (1/s) where wall spray / mist candidates start to survive
   * and where all of them do (B.3). Calm water reads ~0.01, chop alone < 0.05,
   * a rock's wake or a hydraulic jump 1–3.
   */
  SPRAY_GATE_LO: 0.9,
  SPRAY_GATE_HI: 2.2,
  /** Spray candidates thrown per second, per 256² of field (scaled by size²). */
  SPRAY_CANDIDATES_PER_S: 1800,
  /** Of the window's half span, the share the candidates cover (its edges are sponge). */
  SPRAY_AREA: 0.8,
} as const;

/** Slots of the spray field for a budget: the candidates of ~1.7 s (the longest puff lives 1.5 s). */
export function fieldSprayCapacity(budget: WaterFieldBudget): number {
  if (!budget.enabled) return 0;
  return Math.ceil(fieldSprayRate(budget) * 1.7);
}

/** Spray candidates per second for a budget. */
export function fieldSprayRate(budget: WaterFieldBudget): number {
  if (!budget.enabled) return 0;
  return WATER_FIELD.SPRAY_CANDIDATES_PER_S * Math.min(2, budget.size / 256);
}

// ── Budgets (A.4) ────────────────────────────────────────────────────────────

/** How a session steps the field: compute on native WebGPU, a fragment ping-pong otherwise. */
export type WaterFieldDriver = 'compute' | 'fragment';

export interface WaterFieldBudget {
  enabled: boolean;
  /** Cells per side (the texture is size × size). */
  size: number;
  /** Cell size (m). */
  cellSize: number;
  driver: WaterFieldDriver;
}

export const WATER_FIELD_OFF: WaterFieldBudget = Object.freeze({
  enabled: false,
  size: 0,
  cellSize: 0.125,
  driver: 'fragment',
});

/** 256² × 0.125 m — Medium, and every preset on the WebGL2 backend. */
const FIELD_256 = { size: 256, cellSize: 0.125 } as const;
/** 512² × 0.0625 m — High and Ultra on native WebGPU: the same 32 m window, twice as fine. */
const FIELD_512 = { size: 512, cellSize: 0.0625 } as const;

/**
 * The field for a quality preset on this backend: off on Low (which has no
 * SWE to force it); 256² on Medium and on the WebGL2 backend, stepped by the
 * fragment ping-pong there; 512² on High / Ultra with native WebGPU compute.
 */
export function waterFieldBudget(quality: QualityPreset, nativeWebGPU: boolean): WaterFieldBudget {
  if (quality === 'low') return WATER_FIELD_OFF;
  const driver: WaterFieldDriver = nativeWebGPU ? 'compute' : 'fragment';
  const grid = nativeWebGPU && (quality === 'high' || quality === 'ultra') ? FIELD_512 : FIELD_256;
  return { enabled: true, ...grid, driver };
}

// ── Window ───────────────────────────────────────────────────────────────────

/**
 * Where the window goes for a camera at (`x`, `z`) looking along (`dirX`,
 * `dirZ`) (any length; a vertical view leads nowhere): centred `LEAD` of its
 * span ahead, on the field's own cell lattice, moving by whole cells with the
 * SWE window's one-cell hysteresis (`advanceSweWindow`).
 */
export function advanceWaterFieldWindow(
  prev: SweWindow | null,
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  budget: Pick<WaterFieldBudget, 'size' | 'cellSize'>,
): SweWindowStep | null {
  const len = Math.hypot(dirX, dirZ);
  const lead = len > 1e-6 ? (budget.size * budget.cellSize * WATER_FIELD.LEAD) / len : 0;
  return advanceSweWindow(prev, x + dirX * lead, z + dirZ * lead, {
    width: budget.size,
    height: budget.size,
    cellSize: budget.cellSize,
  });
}

// ── Impulses ─────────────────────────────────────────────────────────────────

/** Floats per packed impulse: (x, z, 1 / r², amplitude). */
export const IMPULSE_STRIDE = 4;

/**
 * Ring dents waiting for the next step (rain hits). The queue keeps the newest
 * `4 × MAX_FIELD_IMPULSES`; a step takes up to MAX_FIELD_IMPULSES of the oldest.
 */
export class WaterFieldImpulseQueue {
  readonly packed = new Float32Array(MAX_FIELD_IMPULSES * IMPULSE_STRIDE);
  private queue: number[] = [];
  private static readonly MAX_QUEUED = MAX_FIELD_IMPULSES * 4;

  get pending(): number {
    return this.queue.length / IMPULSE_STRIDE;
  }

  /** A bump of `amplitude` metres (negative = a dent) and `radius` metres at world (x, z). */
  push(x: number, z: number, radius: number, amplitude: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !(radius > 0) || !Number.isFinite(amplitude)) return;
    if (this.pending >= WaterFieldImpulseQueue.MAX_QUEUED) this.queue.splice(0, IMPULSE_STRIDE);
    this.queue.push(x, z, 1 / (radius * radius), amplitude);
  }

  /** Pack up to MAX_FIELD_IMPULSES into `packed` (f32); returns how many. */
  pack(): number {
    const n = Math.min(this.pending, MAX_FIELD_IMPULSES);
    for (let i = 0; i < n * IMPULSE_STRIDE; i += 1) this.packed[i] = this.queue[i];
    this.queue.splice(0, n * IMPULSE_STRIDE);
    return n;
  }

  clear(): void {
    this.queue.length = 0;
  }
}

// ── Step inputs and uniforms ─────────────────────────────────────────────────

/** The SWE frame the step is forced by: its `sweFlowMap` texels, decoded. */
export interface WaterFieldForcing {
  /** width × height × 4 floats: (u, w, depth, div). Only the reference reads it; the GPU loads the texture. */
  data?: Float32Array;
  width: number;
  height: number;
  originX: number;
  originZ: number;
  cellSize: number;
}

export interface WaterFieldStepInput {
  size: number;
  cellSize: number;
  /** World lattice cell of texel (0, 0): its centre is at cell · cellSize. */
  originCellX: number;
  originCellZ: number;
  /** Whole cells the content moved through the index frame since the last step (`advanceSweWindow`). */
  shiftX: number;
  shiftZ: number;
  /** Seconds this step integrates (the SWE step interval). */
  dt: number;
  /** Step counter (any u32): the chop noise's time key. */
  step: number;
  /** Null outside the SWE window everywhere (SWE off): the mean flow over still water. */
  swe: WaterFieldForcing | null;
  /** Mean flow outside the SWE window (m/s, world x / z). */
  flowX: number;
  flowZ: number;
  /** Packed impulses (`WaterFieldImpulseQueue.packed`) and how many to apply. */
  impulses: Float32Array;
  impulseCount: number;
}

/** Every scalar the kernel reads, in f32, derived once per step. */
export interface WaterFieldUniformValues {
  size: number;
  dx: number;
  invDx: number;
  dt: number;
  invDt: number;
  dtInvDx: number;
  /** (originCellX + FIELD_CELL_OFFSET) as u32. */
  cellBaseX: number;
  cellBaseZ: number;
  shiftX: number;
  shiftZ: number;
  step: number;
  damp: number;
  courant2: number;
  invSponge: number;
  spongeMin: number;
  chopStep: number;
  chopLo2: number;
  chopInvRange2: number;
  chopDiv: number;
  invWaveDepth: number;
  foamDecay: number;
  foamBankStep: number;
  foamJumpStep: number;
  foamCapStep: number;
  invWetBand: number;
  jumpLo: number;
  jumpInvRange: number;
  capLo2: number;
  capInvRange2: number;
  compressMin: number;
  compressMax: number;
  dryDepth: number;
  stillDepth: number;
  flowX: number;
  flowZ: number;
  /** 1 when the SWE frame forces the field. */
  sweOn: number;
  sweOriginX: number;
  sweOriginZ: number;
  sweInvDx: number;
  /** SWE grid (width, height) and its last cell index (width − 1, height − 1). */
  sweWidth: number;
  sweHeight: number;
  sweMaxX: number;
  sweMaxZ: number;
  impulseCount: number;
}

const f = Math.fround;

/** The uniform values for one step. Both the kernel and the reference read only these. */
export function waterFieldUniformValues(input: WaterFieldStepInput): WaterFieldUniformValues {
  const dt = Math.max(0, input.dt);
  const dx = input.cellSize;
  const c = WATER_FIELD;
  const swe = input.swe && input.swe.width >= 2 && input.swe.height >= 2 ? input.swe : null;
  const square = (v: number) => v * v;
  return {
    size: input.size,
    dx: f(dx),
    invDx: f(1 / dx),
    dt: f(dt),
    invDt: f(dt > 0 ? 1 / dt : 0),
    dtInvDx: f(dt / dx),
    cellBaseX: (input.originCellX + FIELD_CELL_OFFSET) >>> 0,
    cellBaseZ: (input.originCellZ + FIELD_CELL_OFFSET) >>> 0,
    shiftX: Math.trunc(input.shiftX),
    shiftZ: Math.trunc(input.shiftZ),
    step: input.step >>> 0,
    damp: f(Math.exp(-c.WAVE_DAMPING * dt)),
    courant2: f(square((c.WAVE_SPEED * dt) / dx)),
    invSponge: f(1 / SPONGE_CELLS),
    spongeMin: f(c.SPONGE_MIN),
    chopStep: f(c.CHOP_RATE * dt),
    chopLo2: f(square(c.CHOP_SPEED_LO)),
    chopInvRange2: f(1 / (square(c.CHOP_SPEED_HI) - square(c.CHOP_SPEED_LO))),
    chopDiv: f(c.CHOP_DIV),
    invWaveDepth: f(1 / c.WAVE_DEPTH),
    foamDecay: f(Math.exp(-dt / c.FOAM_LIFE)),
    foamBankStep: f(c.FOAM_BANK_RATE * dt),
    foamJumpStep: f(c.FOAM_JUMP_RATE * dt),
    foamCapStep: f(c.FOAM_CAP_RATE * dt),
    invWetBand: f(1 / WATER_SHADER.SWE_WET_BAND),
    jumpLo: f(WATER_SHADER.SWE_JUMP_DIV_LO),
    jumpInvRange: f(1 / (WATER_SHADER.SWE_JUMP_DIV_HI - WATER_SHADER.SWE_JUMP_DIV_LO)),
    capLo2: f(square(c.FOAM_CAP_SLOPE_LO)),
    capInvRange2: f(1 / (square(c.FOAM_CAP_SLOPE_HI) - square(c.FOAM_CAP_SLOPE_LO))),
    compressMin: f(1 / c.FOAM_COMPRESS_MAX),
    compressMax: f(c.FOAM_COMPRESS_MAX),
    dryDepth: f(SWE_DRY_DEPTH),
    stillDepth: f(c.STILL_DEPTH),
    flowX: f(input.flowX),
    flowZ: f(input.flowZ),
    sweOn: swe ? 1 : 0,
    sweOriginX: f(swe?.originX ?? 0),
    sweOriginZ: f(swe?.originZ ?? 0),
    sweInvDx: f(swe ? 1 / swe.cellSize : 0),
    sweWidth: swe?.width ?? 2,
    sweHeight: swe?.height ?? 2,
    sweMaxX: f((swe?.width ?? 2) - 1),
    sweMaxZ: f((swe?.height ?? 2) - 1),
    impulseCount: Math.max(0, Math.min(MAX_FIELD_IMPULSES, Math.floor(input.impulseCount))),
  };
}

// ── Half floats ──────────────────────────────────────────────────────────────

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

/** IEEE half bits of `x`, round to nearest even (what a GPU store into RGBA16F does). */
export function toHalfBits(x: number): number {
  f32Scratch[0] = x;
  const bits = u32Scratch[0];
  const sign = (bits >>> 16) & 0x8000;
  const exp = (bits >>> 23) & 0xff;
  let mant = bits & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
  const e = exp - 127 + 15;
  if (e >= 31) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mant |= 0x800000;
    const shift = 14 - e;
    let half = mant >>> shift;
    const rem = mant & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    if (rem > halfway || (rem === halfway && (half & 1) === 1)) half += 1;
    return sign | half;
  }
  let half = (e << 10) | (mant >>> 13);
  const rem = mant & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && (half & 1) === 1)) half += 1;
  return sign | half;
}

/** The value of half bits `h`. */
export function fromHalfBits(h: number): number {
  const sign = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return sign * m * 2 ** -24;
  if (e === 31) return m ? NaN : sign * Infinity;
  return sign * (1 + m / 1024) * 2 ** (e - 15);
}

/** `x` rounded to the nearest half float. */
export function f16round(x: number): number {
  return fromHalfBits(toHalfBits(x));
}

/** Decode a packed half-float plane (a DataTexture's data) into floats. */
export function decodeHalfFloats(src: Uint16Array, out: Float32Array = new Float32Array(src.length)): Float32Array {
  for (let i = 0; i < src.length; i += 1) out[i] = fromHalfBits(src[i]);
  return out;
}

// ── Noise ────────────────────────────────────────────────────────────────────

/** Hash of a world block and a step: [−1, 1) with 24 bits, exact in f32. */
export function chopHash(blockX: number, blockZ: number, step: number): number {
  const h = pcgHash((pcgHash((pcgHash(blockX >>> 0) + (blockZ >>> 0)) >>> 0) + (step >>> 0)) >>> 0);
  return f(f((h >>> 8) * (1 / 16777216)) * 2 - 1);
}

// ── Mean flow ────────────────────────────────────────────────────────────────

/** Fallback mean flow (m/s, world x / z): the authored downstream. */
export const DEFAULT_FIELD_FLOW = Object.freeze({ x: 0, z: -1.2 });

/**
 * The mean velocity over the wet texels of a packed `sweFlowMap` (half bits,
 * (u, w, depth, div) per texel), every `stride`-th texel: the flow the field
 * carries outside the SWE window. A CPU read of the frame's upload source,
 * not a GPU readback. `DEFAULT_FIELD_FLOW` when no texel is wet.
 */
export function meanSweFlow(bits: ArrayLike<number>, texels: number, stride = 4): { x: number; z: number } {
  let sumX = 0;
  let sumZ = 0;
  let wet = 0;
  const step = Math.max(1, Math.floor(stride));
  for (let t = 0; t < texels; t += step) {
    const o = t * 4;
    if (!(fromHalfBits(bits[o + 2]) > SWE_DRY_DEPTH)) continue;
    const u = fromHalfBits(bits[o]);
    const w = fromHalfBits(bits[o + 1]);
    if (!Number.isFinite(u) || !Number.isFinite(w)) continue;
    sumX += u;
    sumZ += w;
    wet += 1;
  }
  return wet > 0 ? { x: sumX / wet, z: sumZ / wet } : { x: DEFAULT_FIELD_FLOW.x, z: DEFAULT_FIELD_FLOW.z };
}

/**
 * The SWE velocity (u, w) at world (x, z), bilinear over a packed `sweFlowMap`
 * (half bits), or null outside the window / on a dry cell. What the field is
 * forced by there — the waterfall chute drifts with it at its lip.
 */
export function sampleSweFlowBits(
  bits: ArrayLike<number>,
  grid: { width: number; height: number; originX: number; originZ: number; cellSize: number },
  x: number,
  z: number,
): { x: number; z: number } | null {
  const { width, height } = grid;
  if (width < 2 || height < 2 || !(grid.cellSize > 0)) return null;
  const gx = (x - grid.originX) / grid.cellSize;
  const gz = (z - grid.originZ) / grid.cellSize;
  if (!(gx >= 0 && gx <= width - 1 && gz >= 0 && gz <= height - 1)) return null;
  const x0 = Math.min(Math.floor(gx), width - 2);
  const z0 = Math.min(Math.floor(gz), height - 2);
  const fx = gx - x0;
  const fz = gz - z0;
  const at = (c: number) => {
    const v = (cx: number, cz: number) => fromHalfBits(bits[(cz * width + cx) * 4 + c]);
    const a = v(x0, z0) + (v(x0 + 1, z0) - v(x0, z0)) * fx;
    const b = v(x0, z0 + 1) + (v(x0 + 1, z0 + 1) - v(x0, z0 + 1)) * fx;
    return a + (b - a) * fz;
  };
  if (!(at(2) > SWE_DRY_DEPTH)) return null;
  const u = at(0);
  const w = at(1);
  return Number.isFinite(u) && Number.isFinite(w) ? { x: u, z: w } : null;
}
