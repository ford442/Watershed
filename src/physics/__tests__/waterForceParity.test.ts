/**
 * Water-force parity — C++ (emscripten/forces.cpp) vs TypeScript fallback.
 *
 * The worker path runs native math by default and silently degrades to the TS
 * fallback when watershed_native.wasm can't load, so the two implementations
 * have to agree or the raft would feel different depending on asset delivery.
 *
 * Default run (`pnpm test`): pins the TS fallback to committed expectations, so
 * an edit to either implementation that forgets the other shows up as a diff.
 * Native run (`pnpm test:wasm:parity`, needs a built module): additionally loads
 * watershed_native and asserts native ≈ TS within a float epsilon.
 */

import type { NativeWaterForceResult, WatershedNativeModule } from '../../systems/water/wasmAbi';
import { calculateWaterForceFallback, waterForceRefusedFallback } from '../../systems/water/waterForceFallback';
import { createWaterForceBatch } from '../../systems/water/WatershedWasm';
import { WATER_FORCE_FIXTURES, WATER_FORCE_REFUSED_FIXTURES } from './waterForceFixtures';
import { loadNativeFromDisk, nativePairOnDisk } from '../../testing/nativeFromDisk';

/** Committed TS-fallback results, rounded to 4dp. Regenerate deliberately. */
const EXPECTED: NativeWaterForceResult[] = [
  {
    forceX: -239.3792,
    forceY: 11253.1309,
    forceZ: -1773.6646,
    buoyancy: 11767.98,
    drag: 608.65,
    flow: 2381.1375,
    turbulence: 0,
    submergedRatio: 1,
  },
  {
    forceX: 190.5538,
    forceY: 3645.2183,
    forceZ: 985.047,
    buoyancy: 4202.85,
    drag: 1169.4775,
    flow: 163.0312,
    turbulence: 0,
    submergedRatio: 0.3571,
  },
  {
    forceX: 0,
    forceY: 0,
    forceZ: 0,
    buoyancy: 0,
    drag: 0,
    flow: 0,
    turbulence: 0,
    submergedRatio: 0,
  },
  {
    forceX: 1243.1819,
    forceY: 11320.2592,
    forceZ: 8716.9467,
    buoyancy: 11767.98,
    drag: 9254.5233,
    flow: 3108.4578,
    turbulence: 0,
    submergedRatio: 1,
  },
  {
    forceX: 2665.0421,
    forceY: 10368.1811,
    forceZ: 19993.3916,
    buoyancy: 10927.41,
    drag: 17424.3453,
    flow: 2680.7625,
    turbulence: 111.4286,
    submergedRatio: 0.9286,
  },
  {
    forceX: -52.4518,
    forceY: 363.6016,
    forceZ: 1186.8619,
    buoyancy: 616.418,
    drag: 1012.6605,
    flow: 143.6384,
    turbulence: 58.9286,
    submergedRatio: 0.7857,
  },
];

const RESULT_KEYS = Object.keys(EXPECTED[0]) as (keyof NativeWaterForceResult)[];

/** Relative epsilon — float32 in C++ vs float64 in JS never matches bit-for-bit. */
const REL_EPSILON = 1e-3;

function expectClose(actual: number, expected: number, label: string): void {
  const tolerance = Math.max(Math.abs(expected) * REL_EPSILON, 1e-4);
  expect(
    Math.abs(actual - expected),
    `${label}: expected ${expected}, got ${actual}`,
  ).toBeLessThanOrEqual(tolerance);
}

describe('water-force fixtures — TypeScript fallback', () => {
  it('has one committed expectation per fixture', () => {
    expect(EXPECTED).toHaveLength(WATER_FORCE_FIXTURES.length);
  });

  WATER_FORCE_FIXTURES.forEach((fixture, index) => {
    it(`matches the committed result for: ${fixture.name}`, () => {
      const actual = calculateWaterForceFallback(fixture.sample, fixture.config);
      for (const key of RESULT_KEYS) {
        expectClose(actual[key], EXPECTED[index][key], `${fixture.name}.${key}`);
      }
    });
  });
});

describe('water-force refusal (ABI 18) — TypeScript fallback', () => {
  WATER_FORCE_REFUSED_FIXTURES.forEach((fixture) => {
    it(`refuses, as zeros: ${fixture.name}`, () => {
      expect(waterForceRefusedFallback(fixture.sample, fixture.config)).toBe(true);
      const actual = calculateWaterForceFallback(fixture.sample, fixture.config);
      for (const key of RESULT_KEYS) expect(actual[key], key).toBe(0);
    });
  });

  it('refuses none of the ordinary fixtures', () => {
    for (const fixture of WATER_FORCE_FIXTURES) {
      expect(waterForceRefusedFallback(fixture.sample, fixture.config), fixture.name).toBe(false);
    }
  });
});

// The native module is only present after `pnpm build:wasm`, so this block is
// opt-in via WATERSHED_WASM_INTEGRATION=1. Load from disk (file:// + instantiateWasm)
// the same way emscripten/smoke_test.mjs does — getWasm() uses the Vite public URL
// which jsdom cannot import.
const runNative = process.env['WATERSHED_WASM_INTEGRATION'] === '1' && nativePairOnDisk();
const describeNative = runNative ? describe : describe.skip;


describeNative('water-force parity — native C++ vs TypeScript', () => {
  let wasm: WatershedNativeModule;

  beforeAll(async () => {
    wasm = await loadNativeFromDisk();
  });

  it('exposes the expected ABI version', () => {
    // ABI 18 = finite or refused (the refused-row plane, WS_PARTIAL).
    expect(wasm.getVersion()).toBeGreaterThanOrEqual(18);
  });

  it('refuses the same rows as the fallback, as zeros, and keeps the rest of the batch fresh', () => {
    // Refused fixtures that share the ordinary config, mixed into one batch:
    // only the poisoned rows are refused, the others match the fallback.
    const config = WATER_FORCE_FIXTURES[0].config;
    const rows = [
      ...WATER_FORCE_FIXTURES.map((f) => ({ sample: f.sample, refused: false })),
      ...WATER_FORCE_REFUSED_FIXTURES.filter((f) => f.config === config).map((f) => ({ sample: f.sample, refused: true })),
    ];
    const batch = createWaterForceBatch(wasm, rows.length);
    try {
      rows.forEach((row, i) => batch.setSample(i, row.sample));
      batch.compute(config);
      rows.forEach((row, i) => {
        expect(batch.isRefused(i), `row ${i}`).toBe(row.refused);
        expect(waterForceRefusedFallback(row.sample, config), `fallback row ${i}`).toBe(row.refused);
        const native = batch.readResult(i);
        const fallback = calculateWaterForceFallback(row.sample, config);
        for (const key of RESULT_KEYS) expectClose(native[key], fallback[key], `row ${i}.${key}`);
      });
    } finally {
      batch.dispose();
    }
  });

  it('refuses a non-finite config as a whole call: every row zeros and flagged', () => {
    for (const fixture of WATER_FORCE_REFUSED_FIXTURES.filter((f) => f.config !== WATER_FORCE_FIXTURES[0].config)) {
      const one = createWaterForceBatch(wasm, 1);
      try {
        one.setSample(0, fixture.sample);
        one.compute(fixture.config);
        expect(one.isRefused(0), fixture.name).toBe(true);
        const native = one.readResult(0);
        for (const key of RESULT_KEYS) expect(native[key], `${fixture.name}.${key}`).toBe(0);
      } finally {
        one.dispose();
      }
    }
  });

  it('agrees with the TS fallback on every fixture (one-sample batch, its own config)', () => {
    for (const fixture of WATER_FORCE_FIXTURES) {
      const { sample, config } = fixture;
      const one = createWaterForceBatch(wasm, 1);
      one.setSample(0, sample);
      one.compute(config);
      const native = one.readResult(0);
      one.dispose();
      const fallback = calculateWaterForceFallback(sample, config);
      for (const key of RESULT_KEYS) {
        expectClose(native[key], fallback[key], `${fixture.name}.${key}`);
      }
    }
  });

  it('a many-sample batch under one config matches the fallback per sample', () => {
    // All fixtures sharing one config so a single batch call covers them.
    const config = WATER_FORCE_FIXTURES[0].config;
    const batch = createWaterForceBatch(wasm, WATER_FORCE_FIXTURES.length);
    try {
      WATER_FORCE_FIXTURES.forEach((fixture, i) => batch.setSample(i, fixture.sample));
      batch.compute(config);

      WATER_FORCE_FIXTURES.forEach((fixture, i) => {
        const batched = batch.readResult(i);
        const fallback = calculateWaterForceFallback(fixture.sample, config);
        for (const key of RESULT_KEYS) {
          expectClose(batched[key], fallback[key], `batch[${i}].${key}`);
        }
      });
    } finally {
      batch.dispose();
    }
  });
});
