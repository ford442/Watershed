/**
 * raft.campaign.test.ts — the raft, headless (#577 B.1, #617 A).
 *
 *   - a delta run drives the raft by default (the map allows no other vehicle), with the page's
 *     body: the hull's two density-1 cuboids (RaftVehicle's `mass={150}` never reaches Rapier),
 *     the raft's SimCore system, the raft's out-of-bounds envelope;
 *   - it floats and the current alone carries it downstream (#617 A.1). Not a segment in 10 s, as
 *     the issue first asked: the delta's current is capped near 0.3 m/s (`flowCap`) and a segment
 *     is about 100 m, so the check is the drift itself — the hull afloat, moving downstream at
 *     10 s and more than a metre down by 40 s. What held it before: the water force scaled for a
 *     1 kg body (it sat on the bed), a blunt-body drag coefficient (0.47: every riffle and slack
 *     held it), Rapier damping 2.0 and a gripping hull (it stuck to the gravel of a riffle);
 *   - it tracks the page: under the same script, the body stays within a centimetre of the
 *     positions the page's main-thread raft (`?physicsWorker=0`) printed, second by second
 *     (verification/fixtures/headless/delta_raft_probe.json, `verification/raft_probe_trace.mjs`).
 *     Not `===` like the runner's pin: the body's small settling steps land up to a second apart.
 *     The probe is the raft's first 15 s, in free water: at 16 s it reaches the bank, and from a
 *     contact on the two drift apart (0.16 m at 16 s, 35 m by 24 s) the way any chaotic contact
 *     turns a millimetre into metres;
 *   - it is deterministic, and the committed delta raft baselines read exactly: every pilot
 *     finishes the delta at every baseline hour (BALANCE.md).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runGameStore } from '../../systems/GameState';
import { parseInputScript } from '../../input/sources/ScriptedSource';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';
import { scriptedHeadlessInput, stepHeadless } from './stepHeadless';
import { baselineName, compareToBaseline, type Baseline } from './report/baseline';
import { runReport, type RunReport } from './report/runReport';

const repo = (path: string): string => fileURLToPath(new URL(`../../../${path}`, import.meta.url));

interface RaftProbe {
  script: unknown;
  page: Array<{ sec: number; segmentIndex: number; pos: [number, number, number] }>;
}

let live: HeadlessRun | null = null;
afterEach(() => {
  live?.dispose();
  live = null;
});

const readBaseline = (pilot: 'cautious' | 'racer' | 'novice'): Baseline =>
  JSON.parse(
    readFileSync(repo(`verification/campaign-baselines/${baselineName({ map: 'delta', vehicle: 'raft', pilot })}`), 'utf8'),
  ) as Baseline;

/** Everything but the wall clock. */
const pure = ({ wallMs: _w, simPerWall: _s, ghost: _g, ...rest }: RunReport) => rest;

describe('the headless raft', () => {
  it('is the delta\'s vehicle, with the page\'s body', async () => {
    live = await createHeadlessRun({ mapId: 'delta', quality: 'medium' });
    expect(live.vehicle).toBe('raft');
    expect(live.raft).not.toBeNull();
    expect(runGameStore(live.ctx.run).hook.getState().vehicleType).toBe('raft');
    expect(live.body.numColliders()).toBe(2);
    // 2 × 0.3 × 3 hull + 1.6 × 0.2 × 2.4 deck at density 1.
    expect(live.body.mass()).toBeCloseTo(2.568, 3);
    live.dispose();

    live = await createHeadlessRun({ mapId: 'delta', quality: 'medium', vehicle: 'runner' });
    expect(live.vehicle).toBe('runner');
    expect(live.raft).toBeNull();
  });

  it('floats and drifts downstream on the current alone (#617 A.1)', async () => {
    // The page's conditions at its default hour: no input at all.
    live = await createHeadlessRun({ mapId: 'delta', quality: 'medium' });
    const raft = live.raft;
    expect(raft).not.toBeNull();
    const z0 = live.body.translation().z;
    const store = runGameStore(live.ctx.run).hook;
    const drift: number[] = [];
    for (let sec = 1; sec <= 40; sec += 1) {
      stepHeadless(live, 60, undefined, { commitEvery: 60 });
      // Afloat: in the water, not resting on the bed, never capsized and reset.
      const submerged = raft!.state.buoyancyState.current.submergedRatio;
      expect(submerged).toBeGreaterThan(0);
      expect(submerged).toBeLessThan(0.5);
      expect(store.getState().isWipeout).toBe(false);
      drift.push(live.body.translation().z - z0);
    }
    // The delta's first reach runs toward −Z.
    expect(drift[9]!).toBeLessThan(0);
    expect(drift[39]!).toBeLessThan(-1);
    expect(drift[39]!).toBeLessThan(drift[19]!);
  });

  it('tracks the page\'s main-thread raft within a centimetre over the probe script', async () => {
    const probe = JSON.parse(readFileSync(repo('verification/fixtures/headless/delta_raft_probe.json'), 'utf8')) as RaftProbe;
    // The page's default launch hour, as the probe ran (no `launchHour`).
    live = await createHeadlessRun({ mapId: 'delta', quality: 'medium' });
    const input = scriptedHeadlessInput(parseInputScript(probe.script));
    const store = runGameStore(live.ctx.run).hook;
    let worst = 0;
    for (const row of probe.page) {
      stepHeadless(live, 60, input, { commitEvery: 60 });
      const p = live.body.translation();
      worst = Math.max(worst, Math.hypot(p.x - row.pos[0], p.y - row.pos[1], p.z - row.pos[2]));
      expect(store.getState().currentSegmentIndex).toBe(row.segmentIndex);
    }
    expect(worst).toBeLessThan(0.01);
  });

  // One run of ten minutes per test: the cautious one is run twice, in two tests, and compared.
  let first: RunReport | null = null;
  for (const pilot of ['cautious', 'racer', 'novice'] as const) {
    it(`reads the delta raft's ${pilot} baseline exactly`, async () => {
      const baseline = readBaseline(pilot);
      expect(baseline.spec.vehicle).toBe('raft');
      const report = await runReport(baseline.spec);
      expect(report.vehicle).toBe('raft');
      expect(compareToBaseline(baseline, report)).toEqual([]);
      if (pilot === 'cautious') first = report;
    });
  }

  it('reports deterministically: a second cautious run is the first', async () => {
    expect(first).not.toBeNull();
    expect(pure(await runReport(readBaseline('cautious').spec))).toEqual(pure(first!));
  });
});
