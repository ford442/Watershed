/**
 * iceBridge.campaign.test.ts — the ice bridge, end to end, with no browser (#610).
 *
 * The glacial source's ice bridge (`glacial-ice-bridge`, glacial_source.json) run headless
 * through SimCore, Rapier, the shipped WASM and its router, on the warm-day launches it is live at:
 *
 *  - a pilot that ignores the telegraph (the plain centreline pilot) drives under the span as it
 *    gives way, is struck by a falling chunk — it overlaps one that is within head height or has
 *    just landed — and the hit lands on the survival layer: soaked, and chilled by the authored
 *    amount (ice water: the chill dominates);
 *  - a pilot that heeds it (`cautious.ts`) sees the same telegraph → active → spent, is never
 *    struck, and carries on down the tube;
 *  - the span gives way under load (a `load` trigger): only once the player is within its load
 *    distance, and sooner on the 14:00 melt (head flow above nominal) than on the 18:00 cool-down;
 *  - at 06:00 the bridge never leaves dormant (it is live only on the warm-day launches);
 *  - two runs stepped alike log the same transitions on the same ghost-clock instants, hang the
 *    span's chunks the same way (the plan is drawn from the run's seeded stream) and record the
 *    same SWE checksums at every split.
 *
 * Maps run on the pilots test's clear day (temperature 0, snowpack 0.3), so the forecast
 * floods nothing and only the hour differs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import glacial from '../../maps/glacial_source.json';
import { createHeadlessRun, type HeadlessRun } from '../../sim/headless/createHeadlessRun';
import { centrelinePilot } from '../../sim/headless/pilots/centreline';
import { cautiousPilot } from '../../sim/headless/pilots/cautious';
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

const BRIDGE = parseHazards(glacial.hazards).find((h) => h.id === 'glacial-ice-bridge')!;
/** The tube's third reach: well past the span, so a held pilot has to have carried on. */
const PAST_SEGMENT = 6;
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
  /** Survival, and the nearest chunk's distance to the body, the moment the bridge struck. */
  atHit: { wetness: number; coreTemp: number; nearest: number } | null;
  coreBeforeActive: number | null;
  /** The span's chunks as they hung when it armed: x, y, z, radius, state, lift per chunk. */
  layout: number[];
  /** Horizontal metres from the body to the anchor when the span gave way (began to telegraph). */
  telegraphDistance: number | null;
}

async function drive(launchHour: number, pilotOf: (run: HeadlessRun) => Pilot): Promise<Drive> {
  live = await createHeadlessRun({
    mapId: 'glacial',
    launchHour,
    conditions: { temperature: 0, snowpackIndex: 0.3 },
    quality: 'medium',
  });
  const run = live;
  const events: string[] = [];
  let atHit: Drive['atHit'] = null;
  let coreBeforeActive: number | null = null;
  let layout: number[] = [];
  let telegraphDistance: number | null = null;
  const offs = [
    gameEvents.on('hazard-phase', (e) => {
      events.push(`${e.hazardId}:${e.phase}`);
      if (e.phase === 'telegraph') {
        const debris = getLiveHazards().find((h) => h.id === e.hazardId)?.debris;
        if (debris) layout = Array.from(debris.data, (v) => Math.round(v * 100) / 100);
        const p = run.body.translation();
        if (e.anchor) telegraphDistance = Math.hypot(p.x - e.anchor.x, p.z - e.anchor.z);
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
    return { events, log: getRecordedHazardLog(), checksums: getRecordedSplitChecksums(), result, atHit, coreBeforeActive, layout, telegraphDistance };
  } finally {
    for (const off of offs) off();
  }
}

describe('glacial ice bridge on a warm-day launch (headless)', () => {
  it('is authored with debris, a reach and a consequence, live on the warm-day launches', () => {
    expect(BRIDGE.kind).toBe('iceBridge');
    expect(BRIDGE.hours).toEqual([12, 13, 14, 15, 16, 17, 18, 19]);
    expect(BRIDGE.debris?.count).toBeGreaterThan(2);
    expect(BRIDGE.consequence?.chill).toBeGreaterThan(0);
  });

  it('strikes a pilot that ignores the telegraph, by a chunk that overlaps them', async () => {
    const { events, result, atHit, coreBeforeActive } = await drive(18, centrelinePilot);
    expect(result.wipeout).toBeNull();
    expect(result.stop).toBe('until');
    const id = BRIDGE.id;
    expect(events).toEqual([`${id}:armed`, `${id}:telegraph`, `${id}:active`, `${id}:hit`, `${id}:spent`]);
    expect(atHit).not.toBeNull();
    // Struck by a chunk, not by the hour: one is within its size + the body's radius.
    expect(atHit!.nearest).toBeLessThanOrEqual(BRIDGE.debris!.size + 0.7 + 0.5);
    expect(atHit!.wetness).toBeGreaterThan(0.4);
    // The chill dominates: this is ice water.
    expect(BRIDGE.consequence!.chill!).toBeGreaterThan(BRIDGE.consequence!.wetness! * 0.5);
    expect(coreBeforeActive).not.toBeNull();
    expect(atHit!.coreTemp).toBeLessThan(coreBeforeActive! - BRIDGE.consequence!.chill! * 0.9);
  });

  it('never strikes a pilot that heeds the telegraph, which then carries on', async () => {
    const { events, result } = await drive(18, cautiousPilot);
    expect(result.wipeout).toBeNull();
    expect(result.stop).toBe('until');
    const id = BRIDGE.id;
    expect(events).toEqual([`${id}:armed`, `${id}:telegraph`, `${id}:active`, `${id}:spent`]);
  });

  it('gives way under load, and sooner on the 14:00 melt than the 18:00 cool-down (#610)', async () => {
    expect(BRIDGE.trigger.type).toBe('load');
    const trigger = BRIDGE.trigger as Extract<typeof BRIDGE.trigger, { type: 'load' }>;
    const cool = await drive(18, centrelinePilot);
    live?.dispose();
    live = null;
    const melt = await drive(14, centrelinePilot);
    // Never before the player is on it: within the load distance, after some strain.
    expect(cool.telegraphDistance).not.toBeNull();
    expect(melt.telegraphDistance).not.toBeNull();
    expect(cool.telegraphDistance!).toBeLessThan(trigger.distance);
    expect(melt.telegraphDistance!).toBeLessThan(trigger.distance);
    // The melt hour's strain runs faster, so the span fails with the player further out.
    expect(melt.telegraphDistance!).toBeGreaterThan(cool.telegraphDistance! + 1);
    // Still a fair warning either way: telegraph → active → spent.
    for (const d of [cool, melt]) expect(d.events.slice(1, 3)).toEqual([`${BRIDGE.id}:telegraph`, `${BRIDGE.id}:active`]);
  });

  it('stays dormant on a 06:00 launch', async () => {
    const { events, log, result } = await drive(6, centrelinePilot);
    expect(result.stop).toBe('until');
    expect(events).toEqual([]);
    expect(log).toEqual([]);
  });

  it('logs the same transitions, hangs the span alike and records the same SWE checksums on two runs stepped alike', async () => {
    const a = await drive(18, centrelinePilot);
    live?.dispose();
    live = null;
    const b = await drive(18, centrelinePilot);
    expect(a.log.length).toBe(5);
    expect(a.layout.length).toBe(BRIDGE.debris!.count * DEBRIS_STRIDE);
    expect(b.layout).toEqual(a.layout);
    expect(b.log).toEqual(a.log);
    expect(a.checksums.length).toBeGreaterThan(3);
    expect(b.checksums).toEqual(a.checksums);
    expect(b.result.splits).toEqual(a.result.splits);
  });
});
