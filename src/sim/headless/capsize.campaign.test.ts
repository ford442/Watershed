/**
 * capsize.campaign.test.ts — the raft going over, headless (#624 A, C).
 *
 *   - a delta run capsizes, swims to the hull, climbs back aboard and finishes, the same way
 *     twice: the same report, the same vehicle-mode log in its `.wsghost` (step for step), every
 *     capsize cued and followed by the swim, the climb and the raft again;
 *   - non-lethal survival: with the swim made deadly (`--set SWIM.COLD_BASE_PER_SEC`), the same
 *     run dies in the water without the assist and finishes with it, the capsizes all survived.
 *
 * The cautious paddler at 18:00 goes over on the first bend's bank about 14 s in (the old raft
 * teleported back to its last safe spot there, unseen); see verification/campaign-baselines/.
 */
import { describe, expect, it } from 'vitest';
import { breathe } from '../../testing/breathe';
import { runReport, type RunReport, type RunSpec } from './report/runReport';
import type { VehicleEvent } from '../../systems/vehicle/vehicleModeTypes';

/** Everything but the wall clock (the ghost is compared by its vehicle log). */
const pure = ({ wallMs: _w, simPerWall: _s, ghost: _g, ...rest }: RunReport) => rest;

const vehicleEventsOf = (report: RunReport): VehicleEvent[] => {
  expect(report.ghost).toBeTypeOf('string');
  return (JSON.parse(report.ghost!) as { vehicleEvents?: VehicleEvent[] }).vehicleEvents ?? [];
};

const DELTA: RunSpec = { map: 'delta', pilot: 'cautious', vehicle: 'raft', launchHour: 18 };

describe('the raft capsizes, the player swims and climbs back aboard (#624)', () => {
  it('capsizes, swims, reboards and finishes, identically twice', async () => {
    const first = await runReport({ ...DELTA, exportGhost: true });
    await breathe();
    const again = await runReport({ ...DELTA, exportGhost: true });
    expect(pure(again)).toEqual(pure(first));
    expect(vehicleEventsOf(again)).toEqual(vehicleEventsOf(first));

    expect(first.finished).toBe(true);
    expect(first.deaths).toEqual([]);
    const modes = first.vehicleModes;
    expect(modes.capsizes).toBeGreaterThan(0);
    expect(modes.reboards).toBe(modes.capsizes);
    expect(modes.uncued).toBe(0);
    expect(modes.cues).toBeGreaterThanOrEqual(modes.capsizes);
    expect(modes.swimSec).toBeGreaterThan(0);

    // The log: each capsize runs capsizing → swimming → (reboarding ⇄ swimming)… → raft, in step order.
    const log = vehicleEventsOf(first);
    expect(log.filter((e) => e.mode === 'capsizing')).toHaveLength(modes.capsizes);
    for (let i = 1; i < log.length; i += 1) expect(log[i].step).toBeGreaterThanOrEqual(log[i - 1].step);
    let expectNext: string | null = null;
    for (const e of log) {
      if (expectNext) expect(e.mode).toBe(expectNext);
      expectNext = e.mode === 'capsizing' ? 'swimming' : null;
    }
    expect(log.at(-1)?.mode).toMatch(/^(raft|portage)$/);
  }, 240_000);

  it('non-lethal survival: no capsize ends the run', async () => {
    // Every swim is a death in this water: the cold fills in half a second, and the shortest
    // swim (beside the hull, then the one-second climb) is over a second.
    const deadly = { 'SWIM.COLD_BASE_PER_SEC': 2 };
    const lethal = await runReport({ ...DELTA, overrides: deadly, maxDeaths: 1 });
    expect(lethal.vehicleModes.capsizes).toBeGreaterThan(0);
    expect(lethal.deaths).toHaveLength(1);
    expect(lethal.finished).toBe(false);

    await breathe();
    const assisted = await runReport({ ...DELTA, overrides: deadly, assists: { nonLethal: true } });
    expect(assisted.vehicleModes.capsizes).toBeGreaterThan(0);
    expect(assisted.vehicleModes.reboards).toBe(assisted.vehicleModes.capsizes);
    expect(assisted.deaths).toEqual([]);
    expect(assisted.finished).toBe(true);
  }, 240_000);
});
