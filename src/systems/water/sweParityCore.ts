/**
 * sweParityCore — fixed-field scenarios: stepping, sub-cycling, events, hull samples (#435, ABI 17).
 * Needs a real WebGPU device; never imported by the game.
 */
import { type SweEventCall, type SweSim } from './sweSim';
import { WGSL_SWE_MAX_EVENTS_PER_DISPATCH } from './WgslSweSim';
import { sampleSWEFlow } from './sampleSWEFlow';
import { maxDiff, SWE_PARITY_TOLERANCE, type ParityKit } from './sweParityKit';

export async function runCoreScenarios(kit: ParityKit): Promise<void> {
  const { makePair, stepBoth, scrollBoth, surfaceDiff, shortfallDiff, record, scenario, base } = kit;

  await scenario('uniform flow, CFL-clamped step', async () => {
    const pair = await makePair(32, 24, 0.75, () => ({ u: 1, w: 1 }));
    await stepBoth(pair, 1, { ...base, dt: 1 });
    record('uniform flow, CFL-clamped step', pair);
    pair.dispose();
  });

  // ── ABI 17 (#533): sub-cycling, its shortfall, exp damping, the NaN purge,
  // and the packed flow plane ─────────────────────────────────────────────────
  await scenario('sub-cycling: capped steps, shortfall counted across pending readbacks', async () => {
    const pair = await makePair(32, 24, 0.75, (x, z) => ({ u: 1.5, w: -1, h: 0.2 * Math.sin(0.4 * x + 0.3 * z) }));
    // dt 1 s against a ~0.08 s CFL limit: four sub-steps, most of dt owed.
    // Three steps back to back, so two land while the first readback is pending.
    for (let k = 0; k < 3; k += 1) {
      pair.native.step({ ...base, dt: 1 });
      pair.gpu.step({ ...base, dt: 1 });
    }
    await pair.gpu.flush();
    const owed = shortfallDiff(pair);
    const plane = surfaceDiff(pair, base.H);
    record('sub-cycling: capped steps, shortfall counted across pending readbacks', pair, {
      ok: owed.diff < SWE_PARITY_TOLERANCE * 3 && owed.native > 2 && plane < SWE_PARITY_TOLERANCE,
      detail: `shortfall wasm ${owed.native.toFixed(6)} wgsl ${owed.gpu.toFixed(6)}; flow plane ${plane.toExponential(2)}`,
    });
    pair.dispose();
  });

  await scenario('sub-cycling: an uncapped step owes nothing', async () => {
    const pair = await makePair(32, 24, 0.75, (x) => ({ h: x < 16 ? 0.3 : 0, u: 0.5 }));
    // ~2 CFL sub-steps per step: fully integrated, so neither backend owes time.
    await stepBoth(pair, 10, { ...base, dt: 0.15 });
    const owed = shortfallDiff(pair);
    const plane = surfaceDiff(pair, base.H);
    record('sub-cycling: an uncapped step owes nothing', pair, {
      ok: owed.native < 1e-6 && owed.gpu < 1e-6 && plane < SWE_PARITY_TOLERANCE,
      detail: `shortfall wasm ${owed.native.toExponential(2)} wgsl ${owed.gpu.toExponential(2)}; flow plane ${plane.toExponential(2)}`,
    });
    pair.dispose();
  });

  await scenario('lift purges NaN / inf velocity and η', async () => {
    const pair = await makePair(24, 16, 0.5, (x, z) => {
      if (x === 8 && z === 8) return { u: Number.NaN, w: 0.4 };
      if (x === 15 && z === 5) return { h: Number.POSITIVE_INFINITY };
      if (x === 3 && z === 12) return { w: Number.NEGATIVE_INFINITY, h: 0.1 };
      return { u: 0.3 };
    });
    await stepBoth(pair, 5, { ...base, dt: 1 / 60 });
    const finite = [pair.gpu.h, pair.gpu.u, pair.gpu.w].every((plane) => plane.every(Number.isFinite));
    record('lift purges NaN / inf velocity and η', pair, { ok: finite, detail: `wgsl field finite ${finite}` });
    pair.dispose();
  });

  await scenario('flow plane: wet / dry / bank cells, after events and a scroll', async () => {
    const width = 24;
    const height = 16;
    const H = 1.2;
    const pair = await makePair(width, height, 0.5, (x, z) => ({
      b: x < 3 ? 2 : 0.3 * Math.exp(-((x - 12) ** 2) / 12 - ((z - 8) ** 2) / 8),
      u: 0.2 * Math.sin(z),
      w: -0.8,
    }));
    const events: SweEventCall[] = [{ kind: 1, cx: 6, cz: 4, radius: 2.5, strength: 2, dt: 1 / 60 }];
    await stepBoth(pair, 8, { ...base, H, dt: 1 / 60, events });
    const stepped = surfaceDiff(pair, H);
    // A scroll moves the plane with the mirror; the next readback repacks it.
    scrollBoth(pair, 2, -3);
    await pair.gpu.flush();
    const scrolled = surfaceDiff(pair, H);
    record('flow plane: wet / dry / bank cells, after events and a scroll', pair, {
      ok: stepped < SWE_PARITY_TOLERANCE && scrolled < SWE_PARITY_TOLERANCE,
      detail: `flow plane stepped ${stepped.toExponential(2)}, scrolled ${scrolled.toExponential(2)}`,
    });
    pair.dispose();
  });

  await scenario('lake at rest over a bed bump', async () => {
    const pair = await makePair(24, 16, 0.5, (x, z) => ({
      b: 0.6 * Math.exp(-((x - 12) ** 2) / 25 - ((z - 8) ** 2) / 16),
    }));
    await stepBoth(pair, 30, { ...base, dt: 0.01 });
    const maxVel = Math.max(maxDiff(pair.gpu.u, new Float32Array(pair.gpu.u.length)), maxDiff(pair.gpu.w, new Float32Array(pair.gpu.w.length)));
    record('lake at rest over a bed bump', pair, { ok: maxVel < 1e-5, detail: `wgsl max |v| ${maxVel.toExponential(2)}` });
    pair.dispose();
  });

  await scenario('dam break', async () => {
    const pair = await makePair(32, 24, 0.75, (x) => ({ h: x < 16 ? 0.5 : 0 }));
    await stepBoth(pair, 12, { ...base, dt: 0.004 });
    record('dam break', pair);
    pair.dispose();
  });

  await scenario('wetting/drying against a bank', async () => {
    const pair = await makePair(32, 24, 0.75, (x, z) => ({ b: x <= 2 ? 1.5 : 0, h: x === 10 && z === 12 ? 0.5 : 0 }));
    await stepBoth(pair, 40, { ...base, dt: 0.01 });
    record('wetting/drying against a bank', pair);
    pair.dispose();
  });

  await scenario('sampled U-channel, rest then splash', async () => {
    const pair = await makePair(32, 24, 0.75, (x) => {
      const offset = Math.abs(x - 16);
      return { b: offset > 4 ? 3 : 0.9 * (offset / 4) ** 2 };
    });
    await stepBoth(pair, 60, { ...base, dt: 0.01 });
    // The splash goes through addSurface on both — the runtime's path.
    pair.native.addSurface(12 * 32 + 16, 0.4);
    pair.gpu.addSurface(12 * 32 + 16, 0.4);
    await stepBoth(pair, 40, { ...base, dt: 0.005 });
    record('sampled U-channel, rest then splash', pair);
    pair.dispose();
  });

  await scenario('all-dry clamp', async () => {
    const pair = await makePair(8, 8, 1, () => ({ b: 3, u: 0.5 }));
    await stepBoth(pair, 2, { ...base, dt: 0.01 });
    record('all-dry clamp', pair);
    pair.dispose();
  });

  await scenario('every applySWEEvent kind, past one dispatch', async () => {
    const kinds: SweEventCall[] = [
      { kind: 0, cx: 3.5, cz: 3.5, radius: 4, strength: 8, dt: 0.05 },
      { kind: 1, cx: 10, cz: 6, radius: 5, strength: 3, dt: 0.05 },
      { kind: 2, cx: 5, cz: 10, radius: 4, strength: 1.5, dt: 0.05 },
      { kind: 3, cx: 8, cz: 8, radius: 6, strength: 4, dt: 0.05 },
      { kind: 4, cx: 0, cz: 12, radius: 3, strength: 0.3, dt: 0.05 },
    ];
    const events: SweEventCall[] = [];
    while (events.length <= WGSL_SWE_MAX_EVENTS_PER_DISPATCH + 5) events.push(...kinds);
    const pair = await makePair(16, 16, 1, () => ({ w: -1.2 }));
    await stepBoth(pair, 3, { ...base, H: 1.2, dt: 0.02, events });
    record('every applySWEEvent kind, past one dispatch', pair);
    pair.dispose();
  });

  await scenario('hull samples fed to Rapier', async () => {
    const width = 48;
    const height = 32;
    const dx = 0.5;
    const origin = { originX: -12, originZ: -8 };
    const pair = await makePair(width, height, dx, (x, z) => ({
      w: -1,
      b: 0.4 * Math.exp(-((x - 20) ** 2) / 30 - ((z - 16) ** 2) / 20),
    }));
    const events: SweEventCall[] = [
      { kind: 0, cx: 2, cz: 0, radius: 5, strength: 4, dt: 1 / 60 },
      { kind: 1, cx: -4, cz: 2, radius: 4, strength: 2, dt: 1 / 60 },
    ];
    await stepBoth(pair, 45, { ...base, ...origin, dt: 1 / 60, events });
    const flow = (sim: SweSim, worldX: number, worldZ: number) =>
      sampleSWEFlow({
        worldX,
        worldZ,
        flowSpeed: 2,
        enabled: true,
        grid: { h: sim.h, u: sim.u, w: sim.w, b: sim.b, width, height, cellSize: dx, ...origin },
      });
    let hullWorst = 0;
    for (const [x, z] of [[0, 0], [2, 0], [-4, 2], [5.3, -3.1], [-9, 5.5]]) {
      const a = flow(pair.native, x, z);
      const b = flow(pair.gpu, x, z);
      hullWorst = Math.max(
        hullWorst,
        Math.abs(a.speed - b.speed),
        Math.abs(a.dirX - b.dirX),
        Math.abs(a.dirZ - b.dirZ),
        Math.abs(a.surfaceOffset - b.surfaceOffset),
      );
    }
    record('hull samples fed to Rapier', pair, {
      ok: hullWorst < SWE_PARITY_TOLERANCE,
      detail: `hull ${hullWorst.toExponential(2)}`,
    });
    pair.dispose();
  });
}
