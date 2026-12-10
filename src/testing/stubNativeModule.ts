/** Test-only: no production module imports this. */
import { vi } from 'vitest';
import type { WatershedNativeModule } from '../systems/water/wasmAbi';
import { packSurfaceFieldStub } from './sweSurfacePack';

/**
 * A heap-backed stand-in for `watershed_native`'s chore exports:
 * JS emulations of chores.cpp shapes, plus the SWE stubs a
 * grid needs. `order` records the chore calls (`op@srcPtr`).
 */
export function stubNativeModule() {
  const memory = new ArrayBuffer(1 << 18);
  const heap = new Float32Array(memory);
  const heap32 = new Int32Array(memory);
  let next = 16;
  const alloc = (count: number) => {
    const ptr = next * 4;
    next += count;
    return ptr;
  };
  const order: string[] = [];
  const mod = {
    HEAPF32: heap,
    HEAP32: heap32,
    getVersion: () => 12,
    allocateGrid: alloc,
    freeGrid: vi.fn(),
    stepShallowWater: vi.fn((...a: number[]) => a[6]),
    stepShallowWaterInflow: vi.fn((...a: number[]) => a[6]),
    applySWEEvent: vi.fn(() => 1),
    scrollShallowWater: vi.fn(() => 1),
    packSurfaceField: vi.fn(packSurfaceFieldStub(heap)),
    reserveShallowWaterScratch: vi.fn(),
    reduceF32Grid: vi.fn((src: number, count: number, out: number) => {
      order.push(`reduce@${src}`);
      const v = heap.subarray(src >> 2, (src >> 2) + count);
      heap[out >> 2] = Math.min(...v);
      heap[(out >> 2) + 1] = Math.max(...v);
      heap[(out >> 2) + 2] = v.reduce((a, b) => a + b, 0) / count;
      return 1;
    }),
    histogramF32: vi.fn((src: number, _count: number, _lo: number, _hi: number, bins: number) => {
      order.push(`histogram@${src}`);
      heap32[(bins >> 2) + 3] = 42;
      return 1;
    }),
    lumaHistogramU8: vi.fn(() => 1),
    downsampleF32: vi.fn((src: number, _sw: number, _sh: number, dst: number, dw: number, dh: number) => {
      order.push(`downsample@${src}`);
      heap.fill(2, dst >> 2, (dst >> 2) + dw * dh);
      return 1;
    }),
    blurSeparableF32: vi.fn((_src: number, dst: number, w: number, h: number) => {
      order.push('blur');
      heap.fill(3, dst >> 2, (dst >> 2) + w * h);
      return 1;
    }),
  };
  return { mod: mod as unknown as WatershedNativeModule & typeof mod, order };
}
