/**
 * WatershedWasm.test.ts
 *
 * Tests for the WatershedWasm TypeScript bindings.
 *
 * Because the C++ WASM module is not available in the Jest / jsdom environment,
 * these tests focus on:
 *   1. Module exports — verifying that all expected symbols are exported.
 *   2. Pure-TS fallback functions — buoyancyFallback, dragForceFallback.
 *   3. Mock WASM module — validates createSWEGrid memory management and the
 *      full API surface against a lightweight mock.
 *   4. Physics correctness — reference values derived from the C++ formulas.
 */

import { asPtr, heapF32, PARTICLE_SOA_PLANES, WASM_ABI_VERSION, type F32, type WatershedNativeModule } from './wasmAbi';
import { getWasm, peekWasm } from './wasmLoader';
import { buoyancyFallback, calculateBuoyancyAndDragFallback, calculateWaterForceFallback, dragForceFallback } from './waterForceFallback';
import { createWaterForceBatch, createSWEGrid } from './WatershedWasm';

// ---------------------------------------------------------------------------
// 1. Export surface
// ---------------------------------------------------------------------------

describe('WatershedWasm — module exports', () => {
  it('exports getWasm function', () => {
    expect(typeof getWasm).toBe('function');
  });

  it('exports peekWasm function', () => {
    expect(typeof peekWasm).toBe('function');
  });

  it('describes ABI 18: finite or refused, one ABI source (#575)', () => {
    // The loader requires exactly this version (no floor since #533); both the
    // C++ and the TS number are generated from abi.def (wasmAbi.generated.test.ts).
    expect(WASM_ABI_VERSION).toBe(19);
  });

  it('mirrors C++ PARTICLE_SOA_PLANES (px…scale)', () => {
    expect(PARTICLE_SOA_PLANES).toBe(9);
  });

  it('exports createSWEGrid function', () => {
    expect(typeof createSWEGrid).toBe('function');
  });

  it('exports createWaterForceBatch function', () => {
    expect(typeof createWaterForceBatch).toBe('function');
  });

  it('exports buoyancyFallback function', () => {
    expect(typeof buoyancyFallback).toBe('function');
  });

  it('exports dragForceFallback function', () => {
    expect(typeof dragForceFallback).toBe('function');
  });

  it('exports native water-force fallback functions', () => {
    expect(typeof calculateBuoyancyAndDragFallback).toBe('function');
    expect(typeof calculateWaterForceFallback).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// 2. buoyancyFallback — physics correctness
// ---------------------------------------------------------------------------

describe('buoyancyFallback', () => {
  // F_b = ρ_water × V × g
  // 1 m³ @ 1000 kg/m³ @ 9.80665 m/s² = 9806.65 N
  it('returns F_b = ρ × V × g for a 1 m³ fully-submerged volume', () => {
    const force = buoyancyFallback(1.0, 1000, 9.80665);
    expect(force).toBeCloseTo(9806.65, 1);
  });

  it('scales linearly with submerged volume', () => {
    const f1 = buoyancyFallback(1.0, 1000, 9.80665);
    const f2 = buoyancyFallback(2.0, 1000, 9.80665);
    expect(f2).toBeCloseTo(f1 * 2, 3);
  });

  it('returns 0 for zero volume', () => {
    expect(buoyancyFallback(0, 1000, 9.8)).toBe(0);
  });

  it('returns 0 for negative volume', () => {
    expect(buoyancyFallback(-0.5, 1000, 9.8)).toBe(0);
  });

  it('uses default water density 1000 kg/m³ when not specified', () => {
    const withDefault  = buoyancyFallback(1.0);
    const withExplicit = buoyancyFallback(1.0, 1000, 9.80665);
    expect(withDefault).toBeCloseTo(withExplicit, 3);
  });

  it('honours custom fluid densities (e.g. seawater 1025 kg/m³)', () => {
    const force = buoyancyFallback(1.0, 1025, 9.80665);
    expect(force).toBeCloseTo(10051.82, 1);
  });
});

// ---------------------------------------------------------------------------
// 3. dragForceFallback — physics correctness
// ---------------------------------------------------------------------------

describe('dragForceFallback', () => {
  // F_d = ½ × ρ × |v|² × C_d × A
  // v = [1,0,0] m/s, ρ = 1000, C_d = 0.47, A = 1 m²
  // F_d = 0.5 × 1000 × 1 × 0.47 × 1 = 235 N
  it('computes drag for v=[1,0,0], Cd=0.47, A=1, ρ=1000', () => {
    const force = dragForceFallback(1, 0, 0, 0.47, 1.0, 1000);
    expect(force).toBeCloseTo(235, 1);
  });

  it('scales with v² (doubling speed quadruples drag)', () => {
    const f1 = dragForceFallback(1, 0, 0, 0.47, 1.0, 1000);
    const f2 = dragForceFallback(2, 0, 0, 0.47, 1.0, 1000);
    expect(f2).toBeCloseTo(f1 * 4, 3);
  });

  it('returns 0 for zero velocity', () => {
    expect(dragForceFallback(0, 0, 0, 0.47, 1.0, 1000)).toBe(0);
  });

  it('is independent of velocity direction (uses magnitude)', () => {
    const fX = dragForceFallback(2, 0, 0, 0.47, 1.0, 1000);
    const fZ = dragForceFallback(0, 0, 2, 0.47, 1.0, 1000);
    expect(fX).toBeCloseTo(fZ, 5);
  });

  it('scales linearly with C_d', () => {
    const f1 = dragForceFallback(1, 0, 0, 0.47, 1.0, 1000);
    const f2 = dragForceFallback(1, 0, 0, 0.94, 1.0, 1000);
    expect(f2).toBeCloseTo(f1 * 2, 3);
  });

  it('scales linearly with area', () => {
    const f1 = dragForceFallback(1, 0, 0, 0.47, 1.0, 1000);
    const f2 = dragForceFallback(1, 0, 0, 0.47, 3.0, 1000);
    expect(f2).toBeCloseTo(f1 * 3, 3);
  });
});

// ---------------------------------------------------------------------------
// 4. Mock WatershedNativeModule + createSWEGrid
// ---------------------------------------------------------------------------

/**
 * Build a minimal mock of WatershedNativeModule backed by a real ArrayBuffer
 * so that Float32Array views work correctly.
 */
function buildMockModule(): WatershedNativeModule {
  // Allocate 1 MB of backing memory to simulate WASM heap
  const HEAP_SIZE = 1024 * 1024;
  const buffer    = new ArrayBuffer(HEAP_SIZE);
  const HEAPF32   = new Float32Array(buffer);
  const allocations = new Map<number, number>(); // ptr → count
  let   nextPtr = 4; // start at byte 4 (avoid null-ptr confusion)

  const mod: WatershedNativeModule = {
    HEAPF32,
    HEAP32:  new Int32Array(buffer),
    HEAPU8:  new Uint8Array(buffer),

    getVersion:  () => 1,

    computeWaterForcesBatch(
      inputPtr,
      outputPtr,
      sampleCount,
      flowSpeed,
      waterLevel,
      raftMass,
      raftVolume,
      dragCoefficient,
      frontalArea,
      sideArea,
      timeSeconds,
      turbulenceStrength,
      turbulenceFrequency,
    ) {
      const input = new Float32Array(buffer, inputPtr, sampleCount * 8);
      const output = new Float32Array(buffer, outputPtr, sampleCount * 8);
      for (let i = 0; i < sampleCount; i += 1) {
        const s = i * 8;
        const result = calculateWaterForceFallback(
          {
            position: { x: input[s + 0], y: input[s + 1], z: input[s + 2] },
            velocity: { x: input[s + 3], y: input[s + 4], z: input[s + 5] },
            flowDirection: { x: input[s + 6], z: input[s + 7] },
          },
          {
            flowSpeed, waterLevel, raftMass, raftVolume, dragCoefficient,
            frontalArea, sideArea, timeSeconds, turbulenceStrength, turbulenceFrequency,
          },
        );
        output[s + 0] = result.forceX;
        output[s + 1] = result.forceY;
        output[s + 2] = result.forceZ;
        output[s + 3] = result.buoyancy;
        output[s + 4] = result.drag;
        output[s + 5] = result.flow;
        output[s + 6] = result.turbulence;
        output[s + 7] = result.submergedRatio;
      }
      return 1;
    },

    stepShallowWater(hPtr, uPtr, wPtr, bPtr, w, h, dt, g, dx, H) {
      // Minimal no-op: verify every argument is a usable number. bPtr may be 0
      // (ABI 6 spells a flat bed that way) but never NaN/undefined. Checking
      // the trailing H matters most: a caller still on the pre-ABI-6 argument
      // list shifts everything left by one and leaves H undefined, which is
      // the only position where that mistake is visible.
      if (!Number.isFinite(hPtr) || !Number.isFinite(uPtr) ||
          !Number.isFinite(wPtr) || !Number.isFinite(bPtr) ||
          !Number.isFinite(dt) || !Number.isFinite(g) ||
          !Number.isFinite(dx) || !Number.isFinite(H) ||
          w <= 0 || h <= 0) {
        throw new Error('stepShallowWater: invalid arguments');
      }
      return dt;
    },

    allocateGrid(count): number {
      if (count <= 0) return 0;
      const byteCount = count * 4;
      const ptr = nextPtr;
      // Zero-initialise the region
      new Float32Array(buffer, ptr, count).fill(0);
      allocations.set(ptr, count);
      // Advance pointer with 4-byte alignment for Float32Array compatibility
      nextPtr = ptr + byteCount + (4 - (byteCount % 4)) % 4;
      return ptr;
    },

    freeGrid(ptr): void {
      allocations.delete(ptr);
    },

    allocateParticleSoA(capacity): number {
      return this.allocateGrid(PARTICLE_SOA_PLANES * capacity);
    },
    freeParticleSoA(ptr): void {
      // The mock's SoA is an allocateGrid block.
      this.freeGrid(asPtr<F32>(ptr));
    },
    initWaterfallParticles() { return 1; },
    stepWaterfallParticles() { return 1; },
    stepSplashParticles() { return 1; /* heap views only — no C++ numerics in this mock */ },
    applySWEEvent() { return 1; /* source-term kernel not exercised by this mock */ },
    // Not exercised here; present because the bound module always has them.
    // Statuses are WS_OK (1); the step reports the dt it was given (ABI 17).
    stepShallowWaterInflow: (...a: number[]) => a[6],
    stepShallowWaterTidal: (...a: number[]) => a[6],
    scrollShallowWater: () => 1,
    reserveShallowWaterScratch() {},
    routeReach: () => 1,
    routeReachLateral: () => 1,
    routeReachSteady: () => 1,
    routeReachTravelTime: () => 1,
    routedEdgeState: () => ({ eta: 0, speed: 0 }),
    routingDownstreamStage: () => 0,
    reduceF32Grid: () => 1,
    histogramF32: () => 1,
    lumaHistogramU8: () => 1,
    downsampleF32: () => 1,
    blurSeparableF32: () => 1,
    packSurfaceField: () => 1,
  };

  return mod;
}

describe('createSWEGrid', () => {
  let mod: WatershedNativeModule;

  beforeEach(() => {
    mod = buildMockModule();
  });

  it('creates a grid with correct dimensions', () => {
    const grid = createSWEGrid(mod, 8, 4, 0.5);
    expect(grid.width).toBe(8);
    expect(grid.height).toBe(4);
    expect(grid.dx).toBe(0.5);
    grid.dispose();
  });

  it('provides Float32Array views of length width × height', () => {
    const grid = createSWEGrid(mod, 8, 4, 0.5);
    const count = 8 * 4;
    expect(grid.h.length).toBe(count);
    expect(grid.u.length).toBe(count);
    expect(grid.w.length).toBe(count);
    expect(grid.b.length).toBe(count);
    grid.dispose();
  });

  it('initialises all fields to zero', () => {
    const grid = createSWEGrid(mod, 8, 4, 0.5);
    expect(grid.h.every(v => v === 0)).toBe(true);
    expect(grid.u.every(v => v === 0)).toBe(true);
    expect(grid.w.every(v => v === 0)).toBe(true);
    // A zero bed is the flat channel the solver treats as "no bathymetry yet".
    expect(grid.b.every(v => v === 0)).toBe(true);
    grid.dispose();
  });

  it('writes to the h view are visible at hPtr in HEAPF32', () => {
    const grid = createSWEGrid(mod, 4, 4, 0.5);
    grid.h[0] = 3.14;
    // The same buffer underlies both the grid view and HEAPF32
    const heapVal = new Float32Array(mod.HEAPF32.buffer, grid.hPtr, 1)[0];
    expect(heapVal).toBeCloseTo(3.14, 4);
    grid.dispose();
  });

  it('four grids have distinct, non-overlapping pointers', () => {
    const grid = createSWEGrid(mod, 4, 4, 0.5);
    const ptrs = [grid.hPtr, grid.uPtr, grid.wPtr, grid.bPtr];
    expect(new Set(ptrs).size).toBe(ptrs.length);
    grid.dispose();
  });

  it('writes to the b view are visible at bPtr in HEAPF32', () => {
    const grid = createSWEGrid(mod, 4, 4, 0.5);
    grid.b[2] = 0.75;
    const heapVal = new Float32Array(mod.HEAPF32.buffer, grid.bPtr, 4)[2];
    expect(heapVal).toBeCloseTo(0.75, 4);
    grid.dispose();
  });

  it('dispose() does not throw', () => {
    const grid = createSWEGrid(mod, 4, 4, 0.5);
    expect(() => grid.dispose()).not.toThrow();
  });

  it('passes valid args to stepShallowWater without throwing', () => {
    const grid = createSWEGrid(mod, 4, 4, 0.5);
    expect(() =>
      mod.stepShallowWater(grid.hPtr, grid.uPtr, grid.wPtr, grid.bPtr,
        grid.width, grid.height, 0.016, 9.8, grid.dx, 1.0)
    ).not.toThrow();
    grid.dispose();
  });

  it('rejects an omitted bed pointer (ABI 6 arity guard)', () => {
    const grid = createSWEGrid(mod, 4, 4, 0.5);
    // Calling with the pre-ABI-6 argument list shifts every argument left by
    // one, leaving H undefined — the one position where the mistake shows up.
    expect(() =>
      (mod.stepShallowWater as unknown as (...args: number[]) => void)(
        grid.hPtr, grid.uPtr, grid.wPtr,
        grid.width, grid.height, 0.016, 9.8, grid.dx, 1.0)
    ).toThrow(/invalid arguments/);
    grid.dispose();
  });

  it('uses default dx = 0.5 when omitted', () => {
    const grid = createSWEGrid(mod, 4, 4);
    expect(grid.dx).toBe(0.5);
    grid.dispose();
  });

  it('views the heap at each plane pointer, once', () => {
    const grid = createSWEGrid(mod, 4, 4, 0.5);
    grid.h[3] = 9.5;
    expect(new Float32Array(mod.HEAPF32.buffer, grid.hPtr, 16)[3]).toBe(9.5);
    expect(grid.h).toBe(grid.h);
    expect(grid.b.byteOffset).toBe(grid.bPtr);
    grid.dispose();
  });
});

describe('heapF32', () => {
  it('views count floats of the heap at a byte offset', () => {
    const mod = { HEAPF32: new Float32Array(new ArrayBuffer(64)) };
    mod.HEAPF32[3] = 3.5;
    const view = heapF32(mod, 12, 4);
    expect(view.buffer).toBe(mod.HEAPF32.buffer);
    expect(view.length).toBe(4);
    expect(view[0]).toBe(3.5);
  });
});

describe('createWaterForceBatch', () => {
  it('setSample writes the input stride at inputPtr', () => {
    const mod = buildMockModule();
    const batch = createWaterForceBatch(mod, 1);
    batch.setSample(0, {
      position: { x: 1, y: 2, z: 3 },
      velocity: { x: 0, y: 0, z: 0 },
      flowDirection: { x: 0, z: -1 },
    });
    const view = new Float32Array(mod.HEAPF32.buffer, batch.inputPtr, 8);
    expect([...view]).toEqual([1, 2, 3, 0, 0, 0, 0, -1]);
    batch.dispose();
  });
});

describe('native water force helpers', () => {
  let mod: WatershedNativeModule;

  beforeEach(() => {
    mod = buildMockModule();
  });

  it('computes a positive smoke-test value for buoyancy plus drag', () => {
    const value = calculateBuoyancyAndDragFallback(150, 0.4, 0, -3);
    expect(value).toBeGreaterThan(0);
  });

  it('returns downstream force for a submerged stationary raft', () => {
    const result = calculateWaterForceFallback(
      {
        position: { x: 0, y: 0.45, z: -10 },
        velocity: { x: 0, y: 0, z: 0 },
        flowDirection: { x: 0, z: -1 },
      },
      {
        flowSpeed: 4.5,
        waterLevel: 0.5,
        raftMass: 150,
        raftVolume: 1.2,
        dragCoefficient: 0.47,
        frontalArea: 1.05,
        sideArea: 0.7,
        timeSeconds: 0,
        turbulenceStrength: 0,
        turbulenceFrequency: 2,
      },
    );
    expect(result.submergedRatio).toBeGreaterThan(0);
    expect(result.forceZ).toBeLessThan(0);
  });

  it('packs samples into WASM heap and reads batch results', () => {
    const batch = createWaterForceBatch(mod, 1);
    batch.setSample(0, {
      position: { x: 0, y: 0.45, z: -10 },
      velocity: { x: 0, y: 0, z: 0 },
      flowDirection: { x: 0, z: -1 },
    });
    batch.compute({
      flowSpeed: 4.5,
      waterLevel: 0.5,
      raftMass: 150,
      raftVolume: 1.2,
      dragCoefficient: 0.47,
      frontalArea: 1.05,
      sideArea: 0.7,
      timeSeconds: 0,
      turbulenceStrength: 0,
      turbulenceFrequency: 2,
    });

    const result = batch.readResult(0);
    expect(result.forceZ).toBeLessThan(0);
    expect(result.buoyancy).toBeGreaterThan(0);
    batch.dispose();
  });
});

// ---------------------------------------------------------------------------
// 5b. ABI 7 particle SoA plane stride (mock heap, no C++ numerics)
// ---------------------------------------------------------------------------

describe('particle SoA heap layout', () => {
  it('places scale on plane 8 at capacity-stride from px', () => {
    const mod = buildMockModule();
    const capacity = 16;
    const ptr = mod.allocateParticleSoA!(capacity);
    expect(ptr).toBeGreaterThan(0);
    expect(typeof mod.initWaterfallParticles).toBe('function');
    expect(typeof mod.stepWaterfallParticles).toBe('function');
    expect(typeof mod.stepSplashParticles).toBe('function');

    const px = new Float32Array(mod.HEAPF32.buffer, ptr, capacity);
    const scale = new Float32Array(
      mod.HEAPF32.buffer,
      ptr + 8 * capacity * 4,
      capacity,
    );
    px[0] = 1.25;
    scale[0] = 0.5;
    expect(mod.HEAPF32[(ptr >> 2) + 0]).toBe(1.25);
    expect(mod.HEAPF32[(ptr >> 2) + 8 * capacity]).toBe(0.5);
    mod.freeParticleSoA!(ptr);
  });
});
