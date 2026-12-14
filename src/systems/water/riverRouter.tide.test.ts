// @vitest-environment node
/**
 * The delta's tide (#624 B, ABI 19): the map's `tide` holds the SWE window's
 * downstream edge on segments flagged `tidal`, at the run's hour.
 *
 * Runs on the committed pair, so `pnpm test` checks the binary that ships:
 * routing.cpp owns the stage, stepShallowWaterTidal the edge. A tide scaled to
 * 0 must leave the step exactly the pre-tide one.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { loadNativeFromDisk } from '../../testing/nativeFromDisk';
import { getRoutingReach } from '../map/routingReach';
import { DEFAULT_FORECAST_INPUTS, TIDE } from '../../constants/forecast';
import { getMapDefinition } from '../../maps/registry';
import { SWE_MEAN_DEPTH } from './SWEHeightField';
import { createRiverRouter, routedEdgeInflow, type RiverRouter } from './riverRouter';
import { createWasmSweSim, tideStageClamp } from './sweSim';
import type { WatershedNativeModule } from './wasmAbi';

const G = 9.80665;

let wasm: WatershedNativeModule;

beforeAll(async () => {
  wasm = await loadNativeFromDisk();
});

afterEach(() => {
  TIDE.amplitude = 1;
});

function router(launchHour: number): RiverRouter {
  const r = createRiverRouter(wasm, getRoutingReach(), launchHour, {
    forecast: { ...DEFAULT_FORECAST_INPUTS, weather: null },
  });
  if (!r) throw new Error('committed binary has no routing exports');
  return r;
}

/** Chain positions of the delta's tidal and untidal segments. */
function deltaChain(): { tidal: number[]; dry: number[] } {
  const reach = getRoutingReach();
  const tidal: number[] = [];
  const dry: number[] = [];
  reach.segments.forEach((seg, k) => {
    if (seg.mapId !== 'delta') return;
    (reach.tides[k] ? tidal : dry).push(k);
  });
  return { tidal, dry };
}

describe('routing reach — the delta tide', () => {
  it('carries the authored tide on exactly the tidal delta segments', () => {
    const level = getMapDefinition('delta').levelData;
    expect(level.tide).toBeDefined();
    const authored = level.segments.filter((s) => s.tidal).map((s) => s.index);
    const { tidal } = deltaChain();
    const reach = getRoutingReach();
    expect(tidal.map((k) => reach.segments[k].index)).toEqual(authored);
    // No other map is tidal (the tide is authored on delta_rapids only).
    reach.tides.forEach((tide, k) => {
      if (tide) expect(reach.segments[k].mapId).toBe('delta');
    });
  });
});

describe('RiverRouter.downstreamStage', () => {
  it('is undefined off the tidal segments, a bounded stage on them', () => {
    const r = router(6);
    const { tidal, dry } = deltaChain();
    for (const k of dry) expect(r.downstreamStage(k)).toBeUndefined();
    expect(r.downstreamStage(0)).toBeUndefined();
    const amp = getMapDefinition('delta').levelData.tide!.amplitude;
    for (const k of tidal) {
      const stage = r.downstreamStage(k)!;
      expect(Number.isFinite(stage)).toBe(true);
      expect(Math.abs(stage)).toBeLessThanOrEqual(amp + 1e-6);
    }
    r.dispose();
  });

  it('is high water at the authored phase hour and differs at 06:00 and 14:00', () => {
    const tide = getMapDefinition('delta').levelData.tide!;
    const k = deltaChain().tidal[0];
    const dawn = router(6);
    const afternoon = router(14);
    const atPhase = router(tide.phaseHour);
    expect(atPhase.downstreamStage(k)!).toBeCloseTo(tide.amplitude, 4);
    expect(Math.abs(dawn.downstreamStage(k)! - afternoon.downstreamStage(k)!)).toBeGreaterThan(0.2);
    for (const r of [dawn, afternoon, atPhase]) r.dispose();
  });

  it('follows the run clock', () => {
    const k = deltaChain().tidal[0];
    const r = router(9);
    const before = r.downstreamStage(k)!;
    for (let s = 0; s < 1800; s += 1) r.advance(1);
    expect(r.downstreamStage(k)!).not.toBe(before);
    r.dispose();
  });

  it('is undefined everywhere with tide.amplitude = 0 (the balance knob)', () => {
    TIDE.amplitude = 0;
    const r = router(6);
    for (const k of deltaChain().tidal) {
      expect(r.downstreamStage(k)).toBeUndefined();
      expect(routedEdgeInflow(r, k, SWE_MEAN_DEPTH, G)).not.toHaveProperty('downEta');
    }
    r.dispose();
  });
});

describe('the SWE step under a tide', () => {
  /** A 16 × 24 sloped channel stepped `steps` times with the given downstream stage. */
  function run(downEta: number | undefined, steps = 600) {
    const sim = createWasmSweSim(wasm, 16, 24, 0.75);
    for (let z = 0; z < 24; z += 1) for (let x = 0; x < 16; x += 1) sim.b[z * 16 + x] = 0.01 * z;
    sim.commitBed();
    for (let s = 0; s < steps; s += 1) {
      sim.step({
        dt: 1 / 60, g: G, H: SWE_MEAN_DEPTH, originX: 0, originZ: 0, events: [],
        edgeEta: 0.2,
        ...(downEta === undefined ? {} : { downEta }),
      });
    }
    const out = { h: Float32Array.from(sim.h), w: Float32Array.from(sim.w) };
    sim.dispose();
    return out;
  }

  it('a stage of 0 is the routed-edge step bit for bit', () => {
    const plain = run(undefined, 120);
    const slack = run(0, 120);
    expect(Array.from(slack.h)).toEqual(Array.from(plain.h));
    expect(Array.from(slack.w)).toEqual(Array.from(plain.w));
  });

  it('a high tide raises the estuary row and slows the river; a low tide drains it', () => {
    const high = run(0.35);
    const low = run(-0.35);
    const row0 = (f: Float32Array) => f.slice(0, 16).reduce((a, b) => a + b, 0) / 16;
    expect(row0(high.h)).toBeGreaterThan(row0(low.h) + 0.1);
    // Downstream is −Z: the river runs with w < 0, slower (less negative) at high tide.
    expect(row0(high.w)).toBeGreaterThan(row0(low.w));
  });

  it('clamps the stage as stepShallowWaterTidal does', () => {
    expect(tideStageClamp(Number.NaN, 1)).toBe(0);
    expect(tideStageClamp(5, 1)).toBe(2);
    expect(tideStageClamp(-5, 1)).toBeCloseTo(-0.9, 6);
    expect(tideStageClamp(0.3, 0)).toBe(0);
  });
});
