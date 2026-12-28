/**
 * pilotRecord.ts — runs to test a verifier with: a pilot's recorded finish, and a record with one
 * step changed (#642 A.3, #660 B).
 *
 * The record is made the page's way (createHeadlessRun's `recordRun`: the recorder sits in
 * `sampleSimContext`), so a finish by the racer is a `.wsrun` like any player's. The campaign
 * tests and the league service's (server/test/) share it, so no recorded file has to be committed
 * and re-recorded with every gameplay change.
 *
 * Headless only (scripts/check-dependency-direction.mjs).
 */
import { currentRunRecordFile } from '../../../experience/runRecordFile';
import { simFingerprint } from '../../../experience/simTunables';
import { encodeRunSteps } from '../../../systems/runRecord/runRecordCodec';
import { RUN_STEP_FIELDS } from '../../../systems/runRecord/runStepLog';
import { exportWsRunToJson, parseWsRun } from '../../../systems/runRecord/wsrunFile';
import type { AssistSettings } from '../../../systems/settings/access';
import { getLiveAssists, setLiveAssists } from '../../../systems/settings/accessRuntime';
import { createHeadlessRun, type HeadlessRunOptions } from '../createHeadlessRun';
import { createNamedPilot, type PilotName } from '../pilots/registry';
import { runUntil } from '../pilots/runUntil';
import { readHeadless } from '../stepHeadless';

export interface PilotRecordOptions extends HeadlessRunOptions {
  pilot?: PilotName;
  /** Assists in force for the whole run. */
  assists?: AssistSettings;
  maxFrames?: number;
  commitEvery?: number;
}

/** A pilot's run to the finish as `.wsrun` text; throws when it does not get there. */
export async function recordPilotFinish(options: PilotRecordOptions): Promise<string> {
  const { pilot = 'racer', assists, maxFrames = 12_000, commitEvery = 1, ...runOptions } = options;
  const before = { ...getLiveAssists() };
  if (assists) setLiveAssists(assists);
  try {
    const run = await createHeadlessRun({ quality: 'medium', ...runOptions, recordRun: true });
    try {
      const { stop } = runUntil(run, createNamedPilot(pilot, run), { maxFrames, commitEvery });
      if (stop !== 'finished') throw new Error(`the ${pilot} did not finish: ${stop}`);
      const file = readHeadless(run, () => currentRunRecordFile({ commitEvery, pose: run.body.translation(), sim: simFingerprint() }));
      if (!file) throw new Error('the run kept no record');
      return exportWsRunToJson(file);
    } finally {
      run.dispose();
    }
  } finally {
    setLiveAssists(before);
  }
}

/** `text` with step `frame`'s row rewritten by `edit` (the log re-encoded, the claim untouched). */
export function tamperStep(text: string, frame: number, edit: (row: Float64Array) => void): string {
  const parsed = parseWsRun(text);
  if (!parsed.ok) throw new Error(parsed.message);
  const { file, steps } = parsed;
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
