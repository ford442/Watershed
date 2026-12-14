/**
 * sweParityHydro — routed upstream edge (ABI 10) and the #397 hydroContrast gates on both backends (#435).
 * Needs a real WebGPU device; never imported by the game.
 */
import { createWasmSweSim } from './sweSim';
import { createWgslSweSim } from './WgslSweSim';
import { createSWEGrid } from './WatershedWasm';
import {
  HYDRO_CONTRAST_MARGINS,
  hydroSegmentIndices,
  measureEdgeStageContrastWith,
  measureHydroHourContrastWith,
  routedEdgeEtaAt,
  STORM_SURGE_FIXTURE,
  type HydroEdgeContrast,
  type HydroEdgeStepper,
  type HydroEventApplier,
} from './hydroContrast';
import { parseHydroEvents } from './hydroEvents';
import { G, maxDiff, SWE_PARITY_TOLERANCE, type ParityKit } from './sweParityKit';
import glacial from '../../maps/glacial_source.json';
import hydro from '../../maps/hydro_dam.json';
import delta from '../../maps/delta_rapids.json';
import lumber from '../../maps/lumber_flume.json';

export async function runHydroScenarios(kit: ParityKit): Promise<void> {
  const { wasm, device, results, makePair, stepBoth, record, scenario, base } = kit;

  // Routed upstream edge (ABI 10): stepShallowWaterInflow vs swe.wgsl with
  // edgeActive. The edge stage is one routed number; both backends must turn
  // it into the same field.
  await scenario('routed edge: reference stage over a bumpy, partly dry bed', async () => {
    const pair = await makePair(24, 16, 0.5, (x, z) => {
      const b = x < 2 ? 1.6 : 1.3 * Math.exp(-((x - 12) ** 2) / 20 - ((z - 15) ** 2) / 12);
      return { b, h: b > 1 ? b - 1 : 0 };
    });
    await stepBoth(pair, 60, { ...base, dt: 1 / 60, edgeEta: 0 });
    const zero = new Float32Array(pair.gpu.u.length);
    const maxVel = Math.max(maxDiff(pair.gpu.u, zero), maxDiff(pair.gpu.w, zero));
    record('routed edge: reference stage over a bumpy, partly dry bed', pair, {
      ok: maxVel < 1e-5,
      detail: `wgsl max |v| ${maxVel.toExponential(2)}`,
    });
    pair.dispose();
  });

  await scenario('routed edge: a raised stage enters upstream and runs downstream', async () => {
    const pair = await makePair(32, 24, 0.75);
    await stepBoth(pair, 45, { ...base, dt: 1 / 60, edgeEta: 0.38 });
    const top = 23 * 32 + 16;
    const entered = pair.gpu.h[top] > 0.19 && pair.gpu.w[top] < 0 && Math.abs(pair.gpu.h[16]) < 1e-4;
    record('routed edge: a raised stage enters upstream and runs downstream', pair, {
      ok: entered,
      detail: `top η ${pair.gpu.h[top].toFixed(4)} w ${pair.gpu.w[top].toFixed(4)}`,
    });
    pair.dispose();
  });

  await scenario('routed edge: sampled U-channel with dry banks, splash leaving upstream', async () => {
    const pair = await makePair(32, 24, 0.75, (x, z) => {
      const off = Math.abs(x - 16);
      const b = off > 9 ? 1.4 : 0.9 * (off / 9) ** 2;
      return { b, h: (b > 1 ? b - 1 : 0) + (off < 4 && Math.abs(z - 20) < 3 ? 0.2 : 0) };
    });
    await stepBoth(pair, 90, { ...base, dt: 1 / 60, edgeEta: 0.25 });
    record('routed edge: sampled U-channel with dry banks, splash leaving upstream', pair);
    pair.dispose();
  });

  // Tide (ABI 19): stepShallowWaterTidal vs swe.wgsl with tideActive. The
  // downstream edge is one stage too; a high tide must back up the estuary row
  // on both backends alike, and a low one drain it.
  for (const downEta of [0.35, -0.35]) {
    const name = `tide: ${downEta > 0 ? 'high' : 'low'} water at the downstream edge under a routed inflow`;
    await scenario(name, async () => {
      const pair = await makePair(32, 24, 0.75, (_x, z) => ({ b: 0.01 * z, h: 0 }));
      await stepBoth(pair, 90, { ...base, dt: 1 / 60, edgeEta: 0.2, downEta });
      record(name, pair);
      pair.dispose();
    });
  }

  // #397 gate through the boundary: hydro 06:00 vs 14:00 with no hydroEvents,
  // only the routed edge, on both backends, and the two must agree.
  const edgeSteppers: Record<'wasm' | 'wgsl', HydroEdgeStepper> = {
    wasm(grid, edgeEta, steps, dt) {
      const sim = createWasmSweSim(wasm, grid.width, grid.height, grid.cellSize);
      sim.h.set(grid.h);
      sim.u.set(grid.u);
      sim.w.set(grid.w);
      sim.b.set(grid.b);
      for (let k = 0; k < steps; k += 1) {
        sim.step({ dt, g: G, H: grid.stillDepth, originX: grid.originX, originZ: grid.originZ, events: [], edgeEta });
      }
      grid.h.set(sim.h);
      grid.u.set(sim.u);
      grid.w.set(sim.w);
      sim.dispose();
    },
    async wgsl(grid, edgeEta, steps, dt) {
      const sim = await createWgslSweSim(device, grid.width, grid.height, grid.cellSize);
      sim.h.set(grid.h);
      sim.u.set(grid.u);
      sim.w.set(grid.w);
      sim.b.set(grid.b);
      sim.uploadField();
      for (let k = 0; k < steps; k += 1) {
        sim.step({ dt, g: G, H: grid.stillDepth, originX: grid.originX, originZ: grid.originZ, events: [], edgeEta });
      }
      await sim.flush();
      grid.h.set(sim.h);
      grid.u.set(sim.u);
      grid.w.set(sim.w);
      sim.dispose();
    },
  };
  await scenario('routed edge: hydro 06:00 vs 14:00 through the boundary, both backends', async () => {
    const scout = routedEdgeEtaAt(wasm, 'hydro', 4, 6);
    const dam = routedEdgeEtaAt(wasm, 'hydro', 4, 14);
    const byBackend: Partial<Record<'wasm' | 'wgsl', HydroEdgeContrast>> = {};
    const failures: string[] = [];
    for (const backend of ['wasm', 'wgsl'] as const) {
      const c = await measureEdgeStageContrastWith(edgeSteppers[backend], scout, dam);
      byBackend[backend] = c;
      if (!(c.maxEtaDelta > HYDRO_CONTRAST_MARGINS.minEtaDelta)) failures.push(`${backend} mesh ${c.maxEtaDelta.toFixed(3)}`);
      if (!(c.hullDelta > HYDRO_CONTRAST_MARGINS.minHullDelta)) failures.push(`${backend} hull ${c.hullDelta.toFixed(3)}`);
    }
    const a = byBackend.wasm!;
    const b = byBackend.wgsl!;
    const disagree = Math.max(
      Math.abs(a.maxEtaDelta - b.maxEtaDelta),
      Math.abs(a.hullStageDelta - b.hullStageDelta),
      Math.abs(a.hullSpeedDelta - b.hullSpeedDelta),
    );
    if (!(disagree < SWE_PARITY_TOLERANCE)) failures.push(`backends disagree by ${disagree.toExponential(2)}`);
    results.push({
      name: 'routed edge: hydro 06:00 vs 14:00 through the boundary, both backends',
      ok: failures.length === 0,
      maxDiff: disagree,
      detail: failures.length
        ? failures.join(', ')
        : `edge η ${scout.toFixed(3)} → ${dam.toFixed(3)}, mesh Δη ${a.maxEtaDelta.toFixed(3)}, hull ${a.hullDelta.toFixed(3)}`,
    });
  });

  // #397 gate on both backends: the three gated maps at 06:00 vs 14:00, plus
  // lumber, whose 14:00 braid is the washout shoal, and the storm fixture's
  // surge front (#464 D).
  const appliers: Record<'wasm' | 'wgsl', HydroEventApplier> = {
    wasm(grid, calls) {
      const heap = createSWEGrid(wasm, grid.width, grid.height, grid.cellSize);
      heap.h.set(grid.h);
      heap.u.set(grid.u);
      heap.w.set(grid.w);
      heap.b.set(grid.b);
      for (const c of calls) {
        wasm.applySWEEvent(
          heap.hPtr, heap.uPtr, heap.wPtr, heap.bPtr,
          grid.width, grid.height, grid.cellSize, grid.originX, grid.originZ, grid.stillDepth,
          c.kind, c.cx, c.cz, c.radius, c.strength, c.dt,
        );
      }
      grid.h.set(heap.h);
      grid.u.set(heap.u);
      grid.w.set(heap.w);
      grid.b.set(heap.b);
      heap.dispose();
    },
    async wgsl(grid, calls) {
      const sim = await createWgslSweSim(device, grid.width, grid.height, grid.cellSize);
      sim.h.set(grid.h);
      sim.u.set(grid.u);
      sim.w.set(grid.w);
      sim.b.set(grid.b);
      sim.uploadField();
      sim.applyEvents({ H: grid.stillDepth, originX: grid.originX, originZ: grid.originZ, events: calls });
      await sim.flush();
      grid.h.set(sim.h);
      grid.u.set(sim.u);
      grid.w.set(sim.w);
      grid.b.set(sim.b);
      sim.dispose();
    },
  };
  const maps = { glacial, hydro, delta, lumber, storm: { hydroEvents: STORM_SURGE_FIXTURE } } as const;
  for (const backend of ['wasm', 'wgsl'] as const) {
    for (const [mapId, map] of Object.entries(maps)) {
      const name = `hydroContrast ${mapId} 06:00 vs 14:00 on ${backend}`;
      await scenario(name, async () => {
        const events = parseHydroEvents(map.hydroEvents);
        const failures: string[] = [];
        let meshVisible = false;
        let worstHull = Number.POSITIVE_INFINITY;
        for (const segment of hydroSegmentIndices(events)) {
          const c = await measureHydroHourContrastWith(appliers[backend], events, segment, 6, 14);
          worstHull = Math.min(worstHull, c.hullDelta);
          if (!(c.hullDelta > HYDRO_CONTRAST_MARGINS.minHullDelta)) {
            failures.push(`seg ${segment} hull ${c.hullDelta.toFixed(3)}`);
          }
          if (c.maxEtaDelta > HYDRO_CONTRAST_MARGINS.minEtaDelta || c.maxBedDelta > HYDRO_CONTRAST_MARGINS.minBedDelta) {
            meshVisible = true;
          }
        }
        if (!meshVisible) failures.push('no segment shows mesh contrast');
        results.push({
          name,
          ok: failures.length === 0,
          maxDiff: 0,
          detail: failures.length ? failures.join(', ') : `min hull delta ${worstHull.toFixed(3)}`,
        });
      });
    }
  }
}
