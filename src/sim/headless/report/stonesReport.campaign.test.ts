/**
 * stonesReport.campaign.test.ts — River Stones on real runs (#611 A).
 *
 *   - a `RunReport` *is* a `StoneRun`: the award reads the headless report as it reads the
 *     page's finish, so a balance sweep can price a change in stones;
 *   - a full campaign, as the committed baselines record it (every map, its best-finishing
 *     pilot, unassisted), banks enough stones to unlock cosmetics into a ledger — and lumber,
 *     which no pilot finishes headless yet (#617), pays its distance and hazards only.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { stonesForRun, type StoneRun } from '../../../systems/journey/stones';
import { applyAward, createLedger, purchase } from '../../../systems/journey/journeyLedger';
import { UNLOCKS } from '../../../systems/journey/unlocks';
import type { Baseline } from './baseline';
import { runReport, type RunReport } from './runReport';

const dir = fileURLToPath(new URL('../../../../verification/campaign-baselines/', import.meta.url));

describe('River Stones from run reports', () => {
  it('awards a headless report directly (a RunReport is a StoneRun)', async () => {
    const report: RunReport = await runReport({ map: 'hydro', pilot: 'racer' });
    const run: StoneRun = report;
    const award = stonesForRun(run, { firstFinish: true });
    expect(report.finished).toBe(true);
    expect(award.lines.map((l) => l.reason)).toEqual(['finish', 'firstFinish', 'distance', 'noAssist']);
    expect(award.lines.find((l) => l.reason === 'distance')?.count).toBe(new Set(report.splits.map((s) => s.segmentIndex)).size);
  });

  it('a full campaign from the baselines banks stones that unlock cosmetics', () => {
    const baselines = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(`${dir}${f}`, 'utf8')) as Baseline)
      .filter((b) => !b.spec.assists);
    const maps = [...new Set(baselines.map((b) => b.spec.map))];
    expect(maps.sort()).toEqual(['delta', 'glacial', 'hydro', 'lumber', 'meander']);
    let ledger = createLedger();
    for (const map of maps) {
      // The map's best result: a finish if any pilot finished it, else the furthest.
      const best = baselines
        .filter((b) => b.spec.map === map)
        .sort((a, b) => Number(b.expect.finished) - Number(a.expect.finished) || b.expect.furthestSegment - a.expect.furthestSegment)[0];
      const e = best.expect;
      const last = e.finished ? (e.finishSegment ?? e.furthestSegment) : e.furthestSegment;
      const run: StoneRun = {
        map,
        finished: e.finished,
        splits: Array.from({ length: last + 1 }, (_, i) => ({ segmentIndex: i, tSec: i })),
        hazards: { survived: e.hazards.survived },
        assistBits: 0,
      };
      const award = stonesForRun(run, { firstFinish: !ledger.finishedMaps.includes(map) });
      expect(award.total, map).toBeGreaterThan(0);
      ledger = applyAward(ledger, award, { map, date: '2026-12-10', finished: e.finished });
    }
    expect([...ledger.finishedMaps].sort()).toEqual(['delta', 'glacial', 'hydro', 'meander']);
    // Spend it, cheapest first: a first campaign buys at least three cosmetics.
    let bought = 0;
    for (const item of [...UNLOCKS].filter((u) => u.cost > 0).sort((a, b) => a.cost - b.cost)) {
      const next = purchase(ledger, item.id);
      if (typeof next === 'string') continue;
      ledger = next;
      bought += 1;
    }
    expect(bought).toBeGreaterThanOrEqual(3);
    expect(bought).toBeLessThan(UNLOCKS.filter((u) => u.cost > 0).length);
  });
});
