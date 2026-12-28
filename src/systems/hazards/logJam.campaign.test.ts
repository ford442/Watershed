/**
 * logJam.campaign.test.ts — the log jam, end to end, with no browser (#610).
 *
 * The lumber flume's log jam (`lumber-log-jam`, lumber_flume.json) run headless through
 * SimCore, Rapier, the shipped WASM and its router, on the evening launches it is live at:
 *
 *  - a pilot that ignores the telegraph (`racer.ts`, which runs through hazards) takes the Timber Chute
 *    while the jam lets go, is struck by a log — overlapping it, not merely near the jam —
 *    and the hit lands on the survival layer: soaked, and chilled by the authored amount;
 *  - a pilot that heeds it (`cautious.ts`) sees the same telegraph → active → spent, is never
 *    struck, and carries on down the flume;
 *  - at 06:00 the jam never leaves dormant (it is live only on the evening launches);
 *  - two runs stepped alike log the same transitions on the same ghost-clock instants, lay the
 *    jam out the same way (the plan is drawn from the run's seeded stream) and record the same
 *    SWE checksums at every split.
 *
 * Maps run on the pilots test's clear day (temperature 0, snowpack 0.3), so the forecast
 * floods nothing and only the hour differs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import lumber from '../../maps/lumber_flume.json';
import { createHeadlessRun, type HeadlessRun } from '../../sim/headless/createHeadlessRun';
import { centrelinePilot } from '../../sim/headless/pilots/centreline';
import { cautiousPilot } from '../../sim/headless/pilots/cautious';
import { racerPilot } from '../../sim/headless/pilots/racer';
import { runUntil } from '../../sim/headless/pilots/runUntil';
import type { Pilot } from '../../sim/headless/pilots/pilot';
import { gameEvents } from '../events/GameEvents';
import { useGameStore } from '../GameState';
import { getActiveSurvivalState } from '../journey/runSession';
import { getRecordedSplitChecksums } from '../ghost/SplitRecorder';
import { DEBRIS_STRIDE } from './hazardDebris';
import { getLiveHazards } from './hazardLive';
import { getRecordedHazardLog } from './hazardLog';
import { parseHazards } from './parseHazards';

const JAM = parseHazards(lumber.hazards).find((h) => h.id === 'lumber-log-jam')!;
/** The Broken Trestle: well past the chute, so a held pilot has to have carried on. */
const PAST_SEGMENT = 9;
const MAX_FRAMES = 12_000;

let live: HeadlessRun | null = null;
afterEach(() => {
  live?.dispose();
  live = null;
});

interface Drive {
  events: string[];
  log: ReturnType<typeof getRecordedHazardLog>;
  checksums: ReturnType<typeof getRecordedSplitChecksums>;
  result: ReturnType<typeof runUntil>;
  /** Survival, and the nearest log's distance to the body, the moment the jam struck. */
  atHit: { wetness: number; coreTemp: number; nearest: number } | null;
  coreBeforeActive: number | null;
  /** The jam's pieces as they hung when it armed: lane (x, z) per log. */
  layout: number[];
}

async function drive(launchHour: number, pilotOf: (run: HeadlessRun) => Pilot): Promise<Drive> {
  live = await createHeadlessRun({
    mapId: 'lumber',
    launchHour,
    conditions: { temperature: 0, snowpackIndex: 0.3 },
    quality: 'medium',
  });
  const run = live;
  const events: string[] = [];
  let atHit: Drive['atHit'] = null;
  let coreBeforeActive: number | null = null;
  let layout: number[] = [];
  const offs = [
    gameEvents.on('hazard-phase', (e) => {
      events.push(`${e.hazardId}:${e.phase}`);
      if (e.phase === 'telegraph') {
        const debris = getLiveHazards().find((h) => h.id === e.hazardId)?.debris;
        if (debris) layout = Array.from(debris.data, (v) => Math.round(v * 100) / 100);
      }
      if (e.phase === 'active') coreBeforeActive = getActiveSurvivalState()?.coreTemp ?? null;
    }),
    gameEvents.on('hazard-hit', (e) => {
      events.push(`${e.hazardId}:hit`);
      const p = run.body.translation();
      const s = getActiveSurvivalState();
      const debris = getLiveHazards().find((h) => h.id === e.hazardId)?.debris;
      let nearest = Infinity;
      if (debris) {
        for (let i = 0; i < debris.count; i += 1) {
          const o = i * DEBRIS_STRIDE;
          nearest = Math.min(nearest, Math.hypot(p.x - debris.data[o]!, p.z - debris.data[o + 2]!));
        }
      }
      atHit = { wetness: s?.wetness ?? 0, coreTemp: s?.coreTemp ?? 1, nearest };
    }),
  ];
  try {
    const result = runUntil(run, pilotOf(run), {
      maxFrames: MAX_FRAMES,
      until: () => useGameStore.getState().currentSegmentIndex >= PAST_SEGMENT,
    });
    return { events, log: getRecordedHazardLog(), checksums: getRecordedSplitChecksums(), result, atHit, coreBeforeActive, layout };
  } finally {
    for (const off of offs) off();
  }
}

describe('lumber flume log jam on an evening launch (headless)', () => {
  it('is authored with debris, a reach and a consequence, live on the evening launches', () => {
    expect(JAM.kind).toBe('logJam');
    expect(JAM.hours).toEqual([16, 17, 18, 19]);
    expect(JAM.debris?.count).toBeGreaterThan(2);
    expect(JAM.consequence?.chill).toBeGreaterThan(0);
  });

  it('strikes a pilot that ignores the telegraph, by a log that overlaps them', async () => {
    const { events, result, atHit, coreBeforeActive } = await drive(18, (run) => racerPilot(run));
    expect(result.wipeout).toBeNull();
    expect(result.stop).toBe('until');
    const id = JAM.id;
    expect(events).toEqual([`${id}:armed`, `${id}:telegraph`, `${id}:active`, `${id}:hit`, `${id}:spent`]);
    expect(atHit).not.toBeNull();
    // Struck by a log, not by the hour: one is within its size + the body's radius.
    expect(atHit!.nearest).toBeLessThanOrEqual(JAM.debris!.size + 0.7 + 0.5);
    expect(atHit!.wetness).toBeGreaterThan(0.4);
    expect(coreBeforeActive).not.toBeNull();
    expect(atHit!.coreTemp).toBeLessThan(coreBeforeActive! - JAM.consequence!.chill! * 0.9);
  });

  it('never strikes a pilot that heeds the telegraph, which then carries on', async () => {
    const { events, result } = await drive(18, cautiousPilot);
    expect(result.wipeout).toBeNull();
    expect(result.stop).toBe('until');
    const id = JAM.id;
    expect(events).toEqual([`${id}:armed`, `${id}:telegraph`, `${id}:active`, `${id}:spent`]);
  });

  it('stays dormant on a 06:00 launch', async () => {
    const { events, log, result } = await drive(6, centrelinePilot);
    expect(result.stop).toBe('until');
    expect(events).toEqual([]);
    expect(log).toEqual([]);
  });

  it('logs the same transitions, lays the jam out alike and records the same SWE checksums on two runs stepped alike', async () => {
    const a = await drive(18, (run) => racerPilot(run));
    live?.dispose();
    live = null;
    const b = await drive(18, (run) => racerPilot(run));
    expect(a.log.length).toBe(5);
    expect(a.layout.length).toBe(JAM.debris!.count * DEBRIS_STRIDE);
    expect(b.layout).toEqual(a.layout);
    expect(b.log).toEqual(a.log);
    expect(a.checksums.length).toBeGreaterThan(3);
    expect(b.checksums).toEqual(a.checksums);
    expect(b.result.splits).toEqual(a.result.splits);
  });
});
