/**
 * runRecord.campaign.test.ts — a `.wsrun` re-simulates to its claim, and only to it (#642 A.3).
 *
 * The record is made the browser's way: the recorder sits in `sampleSimContext`, the function
 * the page's SimCoreTick and a headless step share, and the file is put together by the same
 * `currentRunRecordFile` the page's harness calls. The first run recorded is the input smoke's
 * scripted meander on the smokes' commit cadence — the run headless.campaign.test.ts pins to the
 * browser's splits and SWE checksums — so its claim is the page's own numbers, and the verifier
 * must reach them from the step log alone, in a fresh run, after a round trip through JSON.
 *
 * The other half of the property: one step's input changed, a respawn mark dropped, and the
 * verdict is a mismatch; a record from another build, map revision or setup is refused unrun.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseInputScript } from '../../../input/sources/ScriptedSource';
import { InputButton } from '../../../input/InputFrame';
import { currentRunRecordFile } from '../../../experience/runRecordFile';
import { simFingerprint } from '../../../experience/simTunables';
import { encodeRunSteps } from '../../../systems/runRecord/runRecordCodec';
import { RUN_STEP_FIELDS, RunStepField } from '../../../systems/runRecord/runStepLog';
import { exportWsRunToJson, parseWsRun, type WsRunFile } from '../../../systems/runRecord/wsrunFile';
import { createHeadlessRun, type HeadlessRun, type HeadlessRunOptions } from '../createHeadlessRun';
import { createNamedPilot } from '../pilots/registry';
import { runUntil } from '../pilots/runUntil';
import { respawnHeadless } from '../respawnHeadless';
import { readHeadless, scriptedHeadlessInput, stepHeadless, type HeadlessInput } from '../stepHeadless';
import { verifyRunText } from './verifyRun';

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../../verification/fixtures/${name}`, import.meta.url));

/** The browser's meander at segments 0..3 (headless.campaign.test.ts; the replay smoke prints them). */
const BROWSER_SPLITS = [
  [0, 11400],
  [1, 15400],
  [2, 19500],
  [3, 23500],
];
const BROWSER_CHECKSUMS = ['65fcb57e', '118b1329', '6280ddeb', 'a4da233b'];

const meanderScript = (): HeadlessInput =>
  scriptedHeadlessInput(parseInputScript(JSON.parse(readFileSync(fixture('input/meander_run.json'), 'utf8'))));

let live: HeadlessRun | null = null;
afterEach(() => {
  live?.dispose();
  live = null;
});

/** A fresh recording run, as the page builds one (its obstacle colliders included). */
async function recordingRun(options: Partial<HeadlessRunOptions> = {}): Promise<HeadlessRun> {
  live = await createHeadlessRun({ mapId: 'meander', quality: 'medium', obstacleColliders: true, ...options, recordRun: true });
  return live;
}

/** The run's `.wsrun` text, read the way the page's harness reads it; the run is disposed. */
function finishRecording(run: HeadlessRun, commitEvery: number): string {
  const file = readHeadless(run, () => currentRunRecordFile({ commitEvery, pose: run.body.translation(), sim: simFingerprint() }));
  if (!file) throw new Error('the recording run kept no record');
  run.dispose();
  live = null;
  return exportWsRunToJson(file);
}

/** Record `frames` steps of `input`, one step per call (`between` runs before each). */
async function record(frames: number, input: HeadlessInput, commitEvery: number, between?: (run: HeadlessRun, frame: number) => void): Promise<string> {
  const run = await recordingRun();
  for (let f = 0; f < frames; f += 1) {
    between?.(run, f);
    stepHeadless(run, 1, input, { commitEvery });
  }
  return finishRecording(run, commitEvery);
}

function parsed(text: string): Extract<ReturnType<typeof parseWsRun>, { ok: true }> {
  const result = parseWsRun(text);
  if (!result.ok) throw new Error(result.message);
  return result;
}

/** `text` with step `frame`'s row rewritten by `edit` (the log re-encoded, the claim untouched). */
function tamper(text: string, frame: number, edit: (row: Float64Array) => void): string {
  const { file, steps } = parsed(text);
  const values: number[] = [];
  const counts: number[] = [];
  const push = (row: Float64Array, n: number) => {
    if (n <= 0) return;
    values.push(...row);
    counts.push(n);
  };
  let at = 0;
  for (let r = 0; r < steps.rows; r += 1) {
    const row = steps.values.slice(r * RUN_STEP_FIELDS, (r + 1) * RUN_STEP_FIELDS);
    const n = steps.counts[r]!;
    if (frame >= at && frame < at + n) {
      // Split the row holding `frame`, so that one step alone changes.
      const changed = row.slice();
      edit(changed);
      push(row, frame - at);
      push(changed, 1);
      push(row, at + n - frame - 1);
    } else {
      push(row, n);
    }
    at += n;
  }
  const log = { values: Float64Array.from(values), counts: Uint32Array.from(counts), rows: counts.length, frames: steps.frames };
  return exportWsRunToJson({ ...file, inputs: encodeRunSteps(log) });
}

describe('.wsrun: record, re-simulate, compare', () => {
  // One recording of the meander, shared by the cases that only edit it.
  let meander = '';

  it("verifies the scripted meander to the browser's splits and SWE checksums", async () => {
    meander = await record(1500, meanderScript(), 60);
    const { file, steps } = parsed(meander);
    const { claim } = file;
    // The claim is the page's run (the pin): recording changed nothing about it.
    expect(claim.splits.slice(0, 4).map((s) => [s.segmentIndex, s.tMs])).toEqual(BROWSER_SPLITS);
    expect(claim.checksums.slice(0, 4)).toEqual(BROWSER_CHECKSUMS);
    expect(claim.steps).toBe(1500);
    expect(claim.finishStep).toBeNull();
    // A keyboard-shaped script is a handful of rows however long the run, and small on disk.
    expect(steps.rows).toBeLessThan(100);
    expect(file.inputs.length).toBeLessThan(4096);

    const result = await verifyRunText(meander);
    expect(result.reasons).toEqual([]);
    expect(result.verdict).toBe('verified');
    expect(result.verified?.checksums.slice(0, 4)).toEqual(BROWSER_CHECKSUMS);
    expect(result.verified?.finalChecksum).toBe(claim.finalChecksum);
    expect(result.verified?.pose).toEqual(claim.pose);
  });

  it("fails verification when one step's input is changed", async () => {
    // One frame of jump at 5 s: the runner leaves the water for a moment, and the river sees it.
    const jumped = tamper(meander, 300, (row) => {
      row[RunStepField.BUTTONS] = row[RunStepField.BUTTONS]! | InputButton.JUMP;
    });
    const result = await verifyRunText(jumped);
    expect(result.verdict).toBe('mismatch');
    expect(result.reasons.some((r) => r.startsWith('finalChecksum'))).toBe(true);

    // A camera a hair off for one step — a different heading the runner moves along.
    const nudged = tamper(meander, 700, (row) => {
      const half = 0.01;
      const [x, y, z, w] = [row[RunStepField.QX]!, row[RunStepField.QY]!, row[RunStepField.QZ]!, row[RunStepField.QW]!];
      // q · (rotation about Y by 2·half): still a unit quaternion, so the codec accepts it.
      const c = Math.cos(half);
      const s = Math.sin(half);
      row[RunStepField.QX] = x * c - z * s;
      row[RunStepField.QY] = y * c + w * s;
      row[RunStepField.QZ] = z * c + x * s;
      row[RunStepField.QW] = w * c - y * s;
    });
    expect((await verifyRunText(nudged)).verdict).toBe('mismatch');
  });

  it('refuses an input no device produces, without running it', async () => {
    const paddled = tamper(meander, 100, (row) => {
      row[RunStepField.MOVE_Y] = 4;
    });
    const result = await verifyRunText(paddled);
    expect(result.verdict).toBe('refused');
    expect(result.reasons[0]).toMatch(/damaged_inputs: .*move axis/);
  });

  it('refuses a record from another build, map revision or setup', async () => {
    const { file } = parsed(meander);
    const refusal = async (edit: (f: WsRunFile) => WsRunFile) => {
      const result = await verifyRunText(exportWsRunToJson(edit(structuredClone(file))));
      expect(result.verdict).toBe('refused');
      expect(result.verified).toBeNull();
      return result.reasons.join('; ');
    };
    expect(await refusal((f) => ({ ...f, build: { ...f.build, abi: f.build.abi + 1 } }))).toMatch(/WASM ABI/);
    expect(await refusal((f) => ({ ...f, build: { ...f.build, wasm: '0000000000000000' } }))).toMatch(/WASM binary/);
    expect(await refusal((f) => ({ ...f, build: { ...f.build, sim: 'deadbeef' } }))).toMatch(/sim constants/);
    expect(await refusal((f) => ({ ...f, setup: { ...f.setup, mapRevision: 'deadbeef' } }))).toMatch(/revision/);
    expect(await refusal((f) => ({ ...f, setup: { ...f.setup, mapId: 'atlantis' } }))).toMatch(/unknown map/);
    expect(await refusal((f) => ({ ...f, setup: { ...f.setup, assists: 2 } }))).toMatch(/assisted/);
    expect(await refusal((f) => ({ ...f, setup: { ...f.setup, river: '1a2b3c4d' } }))).toMatch(/player river/);
    expect(await refusal((f) => ({ ...f, version: 99 }))).toMatch(/version_mismatch/);
    expect(await refusal((f) => ({ ...f, claim: { ...f.claim, steps: 1499 } }))).toMatch(/1499 steps/);
  });

  it("replays the wipeout screen's respawn at the step it ran", async () => {
    const text = await record(600, meanderScript(), 1, (run, frame) => {
      if (frame === 240) respawnHeadless(run);
    });
    const { file } = parsed(text);
    expect(file.respawns).toEqual([240]);
    const result = await verifyRunText(text);
    expect(result.reasons).toEqual([]);
    expect(result.verdict).toBe('verified');

    // Without the mark it is another run.
    expect((await verifyRunText(exportWsRunToJson({ ...file, respawns: [] }))).verdict).toBe('mismatch');
  });

  it('verifies a run to the finish: the same finish step and time', async () => {
    // The racer down the lumber flume at 06:00: the campaign's quickest finish (BALANCE.md).
    const run = await recordingRun({ mapId: 'lumber', launchHour: 6, conditions: { temperature: 0, snowpackIndex: 0.3 } });
    const pilot = createNamedPilot('racer', run);
    const result = runUntil(run, pilot, { maxFrames: 9000, commitEvery: 60 });
    expect(result.stop).toBe('finished');
    const finishedAt = run.finish!.stepIndex;
    const text = finishRecording(run, 60);
    const { claim } = parsed(text).file;
    // The recorder's finish is the treadmill's (no respawn: the step counts agree).
    expect(claim.finishStep).toBe(finishedAt);
    expect(claim.timeMs).toBe(Math.round((finishedAt * 1000) / 60));
    // The pilot read the run to decide; the record replays its decisions open-loop.
    const verdict = await verifyRunText(text);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.verdict).toBe('verified');
    expect(verdict.verified?.finishStep).toBe(finishedAt);
    expect(verdict.verified?.timeMs).toBe(claim.timeMs);
  });
});
