/**
 * hazardAssist.campaign.test.ts — a novice under the non-lethal assist meets every shipped hazard
 * and still finishes (#610 balance).
 *
 * The campaign baselines run unassisted at 18:00, so they miss the dam (live at 14:00 only) and
 * say nothing about assists. This runs the novice pilot — the noisiest one — with `nonLethal` on,
 * at an hour each map's hazard is live, through the same `runReport` the balance lab uses:
 *
 *  - the hazard telegraphs and goes active (the novice met it, it was not skipped);
 *  - the run finishes, and none of its deaths are on the hazard's segment;
 *  - the run carries the assist (its run-assist bits), so it would never race an unassisted ghost.
 *
 * Two things outside the hazards stop a run, and the cases steer clear of them rather than hide
 * them: lumber's pilots die at the flume's gaps (segments 29 / 40) on every hour, before and after
 * the log jam shipped (#625), so there the test pins what the hazard owns — telegraphed, survived,
 * no death on its segment — and leaves the finish to the gap; and glacial's 12–15:00 slush tube
 * (segment 3, one past the bridge) can hold an assisted novice in a respawn-and-fall loop, so the
 * bridge is met at 18:00 here (iceBridge.campaign.test.ts covers its 14:00 melt).
 */
import { describe, expect, it } from 'vitest';
import { MAP_REGISTRY, type MapRegistryId } from '../../maps/registry';
import { runReport } from '../../sim/headless/report/runReport';
import { ASSIST_NON_LETHAL } from '../settings/access';
import { parseHazards } from './parseHazards';

interface Case {
  map: MapRegistryId;
  launchHour: number;
  /** The run must finish (false only where something other than the hazard stops every pilot). */
  finishes: boolean;
}

const CASES: Case[] = [
  { map: 'hydro', launchHour: 14, finishes: true },
  { map: 'glacial', launchHour: 18, finishes: true },
  { map: 'meander', launchHour: 18, finishes: true },
  { map: 'lumber', launchHour: 18, finishes: false },
];

describe('a novice under the non-lethal assist on every hazard map (#610)', () => {
  it('covers every map that authors a hazard, and every declared kind', () => {
    const authoring = (Object.keys(MAP_REGISTRY) as MapRegistryId[]).filter(
      (id) => parseHazards(MAP_REGISTRY[id].levelData.hazards).length > 0,
    );
    expect(CASES.map((c) => c.map).sort()).toEqual([...authoring].sort());
    const kinds = new Set(CASES.flatMap((c) => parseHazards(MAP_REGISTRY[c.map].levelData.hazards).map((h) => h.kind)));
    expect([...kinds].sort()).toEqual(['damRelease', 'flashFlood', 'iceBridge', 'logJam']);
  });

  it.each(CASES)('$map at $launchHour:00 — meets the hazard (must finish: $finishes)', async ({ map, launchHour, finishes }) => {
    const report = await runReport({ map, pilot: 'novice', launchHour, assists: { nonLethal: true } });
    const hazards = parseHazards(MAP_REGISTRY[map].levelData.hazards);
    for (const hazard of hazards) {
      const met = report.hazards.list.find((h) => h.id === hazard.id);
      expect(met, `${map}: ${hazard.id} never reported`).toBeDefined();
      expect(met!.telegraphed, `${map}: ${hazard.id} never warned`).toBe(true);
      expect(met!.activated, `${map}: ${hazard.id} never went active`).toBe(true);
      // Whatever the hazard did, no death is on its segment.
      expect(report.deaths.filter((d) => d.segmentIndex === hazard.segmentIndex)).toEqual([]);
    }
    expect(report.assistBits & ASSIST_NON_LETHAL).toBe(ASSIST_NON_LETHAL);
    if (finishes) {
      expect(report.stop).toBe('finished');
      expect(report.finished).toBe(true);
    }
  });
});
