/**
 * headless.interleave.campaign.test.ts — two runs in one process (#593 D, the #577 A.4 check).
 *
 * Every piece of a run's state lives in its RunContext, so runs no longer have
 * to take turns in a process. Two checks, both `===`:
 *
 *  - D.1: the meander (the committed ghost, the browser's replay-smoke pin) and
 *    the hydro dam (the centreline pilot through the 14:00 release) stepped
 *    alternately, one frame each. Each reads exactly its solo run: the meander
 *    the browser's splits and SWE checksums, the dam its own solo digest —
 *    splits, checksums, hazard log, final pose.
 *  - D.2: two runs of the same map and seed, interleaved, produce the same
 *    digest as each other and as a solo run (determinism with no shared state).
 *
 * A digest is read through `readHeadless`, inside the run it belongs to.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { replayPlanFromFile } from '../../input/replay';
import { importGhostFromJson } from '../../systems/ghost/ghostExport';
import { getRecordedSplitChecksums, getRecordedSplits } from '../../systems/ghost/SplitRecorder';
import { getRecordedHazardLog } from '../../systems/hazards/hazardLog';
import { useGameStore } from '../../systems/GameState';
import { createHeadlessRun, type HeadlessRun, type HeadlessRunOptions } from './createHeadlessRun';
import { readHeadless, scriptedHeadlessInput, stepHeadless, type HeadlessInput } from './stepHeadless';
import { centrelinePilot } from './pilots/centreline';

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../verification/fixtures/${name}`, import.meta.url));

/** The replay smoke's numbers for the committed ghost (headless.campaign.test.ts pins the same). */
const REPLAY_SPLITS = [
  [0, 11400],
  [1, 15400],
  [2, 19500],
  [3, 23500],
];
const REPLAY_CHECKSUMS = ['65fcb57e', '118b1329', '6280ddeb', 'a4da233b'];
const MEANDER_FRAMES = 1500;

/** The dam at 14:00 on the pilots' clear day: the release telegraphs, opens and reaches the basin. */
const DAM: HeadlessRunOptions = {
  mapId: 'hydro',
  launchHour: 14,
  conditions: { temperature: 0, snowpackIndex: 0.3 },
  quality: 'medium',
};
const DAM_FRAMES = 4000;
/** The smokes' cadence: React would commit treadmill mounts every 60 frames. */
const COMMIT_EVERY = 60;

interface Digest {
  frames: number;
  splits: number[][];
  checksums: (string | null)[];
  hazards: ReturnType<typeof getRecordedHazardLog>;
  pose: number[];
  segment: number;
  wipeout: boolean;
  finish: HeadlessRun['finish'];
}

const runs: HeadlessRun[] = [];
afterEach(() => {
  for (const run of runs.splice(0)) run.dispose();
});

async function start(options: HeadlessRunOptions): Promise<HeadlessRun> {
  const run = await createHeadlessRun(options);
  runs.push(run);
  return run;
}

function digest(run: HeadlessRun): Digest {
  return readHeadless(run, () => {
    const p = run.body.translation();
    const store = useGameStore.getState();
    return {
      frames: run.clock.frame,
      splits: getRecordedSplits().map((s) => [s.segmentIndex, s.tMs]),
      checksums: getRecordedSplitChecksums(),
      hazards: getRecordedHazardLog(),
      pose: [p.x, p.y, p.z],
      segment: store.currentSegmentIndex,
      wipeout: store.isWipeout,
      finish: run.finish,
    };
  });
}

/** The committed meander ghost as a run and its input. */
async function meander(): Promise<{ run: HeadlessRun; input: HeadlessInput }> {
  const parsed = importGhostFromJson(readFileSync(fixture('headless/meander_run.wsghost'), 'utf8'));
  if (!parsed.ok) throw new Error(`ghost rejected: ${parsed.reason}`);
  const plan = replayPlanFromFile(parsed.file);
  if (!plan) throw new Error('ghost cannot be replayed');
  const run = await start({
    mapId: plan.mapId,
    vehicle: plan.vehicle,
    launchHour: plan.launchHour,
    seed: plan.seed,
    conditions: plan.conditions,
    quality: 'medium',
  });
  return { run, input: scriptedHeadlessInput(plan.script) };
}

async function dam(): Promise<{ run: HeadlessRun; input: HeadlessInput }> {
  const run = await start(DAM);
  return { run, input: centrelinePilot(run) };
}

/** Step every run one frame in turn until each has taken its frame count. */
function interleave(lanes: { run: HeadlessRun; input: HeadlessInput; frames: number }[]): void {
  const most = Math.max(...lanes.map((l) => l.frames));
  for (let frame = 0; frame < most; frame += 1) {
    for (const lane of lanes) {
      if (frame < lane.frames) stepHeadless(lane.run, 1, lane.input, { commitEvery: COMMIT_EVERY });
    }
  }
}

describe('two runs in one process (#593 D)', () => {
  it('D.1: the meander and the hydro dam, interleaved frame by frame, each read their solo run', async () => {
    // The dam's solo run (the meander's solo numbers are the browser's pin).
    const solo = await dam();
    stepHeadless(solo.run, DAM_FRAMES, solo.input, { commitEvery: COMMIT_EVERY });
    const damSolo = digest(solo.run);
    solo.run.dispose();
    runs.length = 0;
    // The dam run did something worth comparing: it crossed splits and the release logged phases.
    expect(damSolo.splits.length).toBeGreaterThan(2);
    expect(damSolo.hazards.length).toBeGreaterThan(0);
    expect(damSolo.checksums.every((c) => typeof c === 'string')).toBe(true);

    const a = await meander();
    const b = await dam();
    interleave([
      { ...a, frames: MEANDER_FRAMES },
      { ...b, frames: DAM_FRAMES },
    ]);

    const meanderDigest = digest(a.run);
    expect(meanderDigest.splits).toEqual(REPLAY_SPLITS);
    expect(meanderDigest.checksums).toEqual(REPLAY_CHECKSUMS);
    expect(meanderDigest.wipeout).toBe(false);
    expect(digest(b.run)).toEqual(damSolo);
  });

  it('D.2: two runs of the same map and seed, interleaved, read the same digest as each other and as a solo run', async () => {
    const solo = await meander();
    stepHeadless(solo.run, MEANDER_FRAMES, solo.input, { commitEvery: COMMIT_EVERY });
    const soloDigest = digest(solo.run);
    expect(soloDigest.splits).toEqual(REPLAY_SPLITS);

    const a = await meander();
    const b = await meander();
    interleave([
      { ...a, frames: MEANDER_FRAMES },
      { ...b, frames: MEANDER_FRAMES },
    ]);
    const da = digest(a.run);
    expect(da).toEqual(digest(b.run));
    expect(da).toEqual(soloDigest);
    expect(da.checksums).toEqual(REPLAY_CHECKSUMS);
  });

  it('keeps a run\'s listeners and store to itself: the other run\'s events never reach them', async () => {
    const a = await meander();
    const b = await dam();
    stepHeadless(a.run, 900, a.input, { commitEvery: COMMIT_EVERY });
    // b has not stepped: its clock, splits and store are untouched by a's 900 frames.
    const db = digest(b.run);
    expect(db.frames).toBe(0);
    expect(db.splits).toEqual([]);
    expect(readHeadless(b.run, () => useGameStore.getState().currentSpeed)).toBe(0);
    expect(digest(a.run).splits.length).toBeGreaterThan(0);
  });
});
