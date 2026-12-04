/**
 * raft.campaign.test.ts — the raft, headless (#577 B.1).
 *
 *   - a delta run drives the raft by default (the map allows no other vehicle), with the page's
 *     body: the hull's two density-1 cuboids (RaftVehicle's `mass={150}` never reaches Rapier),
 *     the raft's SimCore system, the raft's out-of-bounds envelope;
 *   - it tracks the page: under the same script, the body stays within a centimetre of the
 *     positions the page's main-thread raft (`?physicsWorker=0`) printed, second by second
 *     (verification/fixtures/headless/delta_raft_probe.json). Not `===` like the runner's pin:
 *     the body's small settling steps land up to a second apart;
 *   - it is deterministic, and the committed delta raft baselines read exactly. What they pin is a
 *     finding (BALANCE.md): no pilot gets the raft out of segment 0, on the page either.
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

  it('tracks the page\'s main-thread raft within a centimetre over the probe script', async () => {
    const probe = JSON.parse(readFileSync(repo('verification/fixtures/headless/delta_raft_probe.json'), 'utf8')) as RaftProbe;
    // The page's default launch hour, as the probe ran (no `launchHour`).
    live = await createHeadlessRun({ mapId: 'delta', quality: 'medium', obstacleColliders: true });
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

  it('reports deterministically, and the delta raft baselines read exactly', async () => {
    for (const pilot of ['cautious', 'racer', 'novice'] as const) {
      const baseline = JSON.parse(
        readFileSync(repo(`verification/campaign-baselines/${baselineName({ map: 'delta', vehicle: 'raft', pilot })}`), 'utf8'),
      ) as Baseline;
      expect(baseline.spec.vehicle).toBe('raft');
      const report = await runReport(baseline.spec);
      expect(report.vehicle).toBe('raft');
      expect(compareToBaseline(baseline, report)).toEqual([]);
      if (pilot === 'cautious') expect(pure(await runReport(baseline.spec))).toEqual(pure(report));
    }
  });
});
