/**
 * sweParityKit — the shared fixtures of the WGSL ↔ WASM parity suite (#435):
 * pair construction, lock-step stepping, the diff measures and the `record` /
 * `scenario` result plumbing every scenario group in sweParity*.ts uses.
 * Needs a real WebGPU device; never imported by the game.
 */
import type { WatershedNativeModule } from './wasmAbi';
import { createWasmSweSim, type SweEventCall, type SweSim, type SweStepInput } from './sweSim';
import { createWgslSweSim, type WgslSweSim } from './WgslSweSim';
import type { SweInflow } from './sweScroll';

export const SWE_PARITY_TOLERANCE = 1e-5;
export const G = 9.80665;

export interface SweParityResult {
  name: string;
  ok: boolean;
  /** Largest |wasm − wgsl| across the compared quantities. */
  maxDiff: number;
  detail: string;
}

export type Fill = (x: number, z: number) => { h?: number; u?: number; w?: number; b?: number };

export interface Pair {
  native: SweSim;
  gpu: WgslSweSim;
  dispose(): void;
}

export function maxDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < a.length; i += 1) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

export function createParityKit(wasm: WatershedNativeModule, device: GPUDevice) {
  const results: SweParityResult[] = [];

  const makePair = async (width: number, height: number, dx: number, fill?: Fill): Promise<Pair> => {
    const native = createWasmSweSim(wasm, width, height, dx);
    const gpu = await createWgslSweSim(device, width, height, dx);
    for (const sim of [native, gpu]) {
      sim.h.fill(0);
      sim.u.fill(0);
      sim.w.fill(0);
      sim.b.fill(0);
      if (!fill) continue;
      for (let z = 0; z < height; z += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = z * width + x;
          const v = fill(x, z);
          if (v.h !== undefined) sim.h[i] = v.h;
          if (v.u !== undefined) sim.u[i] = v.u;
          if (v.w !== undefined) sim.w[i] = v.w;
          if (v.b !== undefined) sim.b[i] = v.b;
        }
      }
    }
    gpu.uploadField();
    return {
      native,
      gpu,
      dispose() {
        native.dispose();
        gpu.dispose();
      },
    };
  };

  const stepBoth = async (pair: Pair, steps: number, input: SweStepInput) => {
    for (let k = 0; k < steps; k += 1) {
      pair.native.step(input);
      pair.gpu.step(input);
    }
    await pair.gpu.flush();
  };

  /** Largest |wasm − wgsl| over h, u, w, b — what `record` holds to 1e-5. */
  const worstDiff = (pair: Pair) =>
    Math.max(
      maxDiff(pair.native.h, pair.gpu.h),
      maxDiff(pair.native.u, pair.gpu.u),
      maxDiff(pair.native.w, pair.gpu.w),
      maxDiff(pair.native.b, pair.gpu.b),
    );

  /** The window moved: scroll both backends the way WaterForceSystem does. */
  const scrollBoth = (pair: Pair, shiftX: number, shiftZ: number, inflow?: SweInflow) => {
    pair.native.scroll(shiftX, shiftZ, inflow);
    pair.gpu.scroll(shiftX, shiftZ, inflow);
  };

  /** The rasterizer's job: rewrite `b` from a world-space function at the new origin. */
  const rewriteBed = (
    pair: Pair,
    width: number,
    height: number,
    dx: number,
    originX: number,
    originZ: number,
    bedAt: (wx: number, wz: number) => number,
  ) => {
    for (const sim of [pair.native, pair.gpu]) {
      for (let z = 0; z < height; z += 1) {
        for (let x = 0; x < width; x += 1) sim.b[z * width + x] = bedAt(originX + x * dx, originZ + z * dx);
      }
      sim.commitBed();
    }
  };

  /** World XZ of the largest η, given the window's origin. */
  const peakWorld = (sim: SweSim, dx: number, originX: number, originZ: number) => {
    let best = -Infinity;
    let idx = 0;
    for (let i = 0; i < sim.h.length; i += 1) {
      if (sim.h[i] > best) {
        best = sim.h[i];
        idx = i;
      }
    }
    return { x: originX + (idx % sim.width) * dx, z: originZ + Math.floor(idx / sim.width) * dx, eta: best };
  };

  /** Largest |wasm − wgsl| over the packed flow plane (u, w, depth, div), ABI 17. */
  const surfaceDiff = (pair: Pair, meanDepth: number) =>
    maxDiff(pair.native.packSurface(meanDepth), pair.gpu.packSurface(meanDepth));

  /** |wasm − wgsl| shortfall since the last take, and the wasm value. */
  const shortfallDiff = (pair: Pair) => {
    const native = pair.native.takeShortfall();
    const gpu = pair.gpu.takeShortfall();
    return { native, gpu, diff: Math.abs(native - gpu) };
  };

  const record = (name: string, pair: Pair, extra?: { ok: boolean; detail: string }) => {
    const diffs = {
      h: maxDiff(pair.native.h, pair.gpu.h),
      u: maxDiff(pair.native.u, pair.gpu.u),
      w: maxDiff(pair.native.w, pair.gpu.w),
      b: maxDiff(pair.native.b, pair.gpu.b),
    };
    const worst = Math.max(diffs.h, diffs.u, diffs.w, diffs.b);
    const within = worst < SWE_PARITY_TOLERANCE;
    results.push({
      name,
      ok: within && (extra?.ok ?? true),
      maxDiff: worst,
      detail:
        `h ${diffs.h.toExponential(2)} u ${diffs.u.toExponential(2)} ` +
        `w ${diffs.w.toExponential(2)} b ${diffs.b.toExponential(2)}` +
        (extra ? `; ${extra.detail}` : ''),
    });
  };

  const scenario = async (name: string, body: () => Promise<void>) => {
    try {
      await body();
    } catch (error) {
      results.push({ name, ok: false, maxDiff: Number.NaN, detail: `threw: ${String(error)}` });
    }
  };

  const base = { g: G, H: 1, originX: 0, originZ: 0, events: [] as SweEventCall[] };

  return {
    wasm,
    device,
    results,
    makePair,
    stepBoth,
    worstDiff,
    scrollBoth,
    rewriteBed,
    peakWorld,
    surfaceDiff,
    shortfallDiff,
    record,
    scenario,
    base,
  };
}

export type ParityKit = ReturnType<typeof createParityKit>;
