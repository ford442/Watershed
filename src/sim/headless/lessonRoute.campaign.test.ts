/**
 * lessonRoute.campaign.test.ts — First Descent's input scripts (keyboard, gamepad, touch), held
 * to the sim.
 *
 * `verification/fixtures/input/first_descent_<device>.json` are what the lesson smoke plays in the
 * page (`pnpm test:input-smoke:lesson`). Here each is played headless: every lesson the runner's
 * registry row names is done, none skipped, and the reach is finished.
 *
 * The scripts are the student pilot's own run (pilots/student.ts), its stick shaped like each
 * device. Re-record after a change that moves the run: `LESSON_ROUTES_WRITE=1 pnpm test:campaign
 * lessonRoute`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ScriptedDevice } from '../../input/scriptedRun';
import { parseInputScript } from '../../input/sources/ScriptedSource';
import { FIRST_DESCENT_LAUNCH_HOUR } from '../../maps/first_descent';
import { runEvents } from '../../systems/events/GameEvents';
import { getLessonView } from '../../systems/lessons/lessonRun';
import { VEHICLES } from '../../vehicles/registry';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';
import { createNamedPilot } from './pilots/registry';
import { runUntil } from './pilots/runUntil';
import { respawnHeadless } from './respawnHeadless';
import { recordScript, scriptText, type ScriptRow } from './scriptRecorder';
import { readHeadless, scriptedHeadlessInput, type HeadlessInput } from './stepHeadless';

const WRITE = process.env['LESSON_ROUTES_WRITE'] === '1';
const DEVICES: readonly ScriptedDevice[] = ['keyboard-mouse', 'gamepad', 'touch'];

const fixture = (device: ScriptedDevice): string =>
  fileURLToPath(new URL(`../../../verification/fixtures/input/first_descent_${device === 'keyboard-mouse' ? 'keyboard' : device}.json`, import.meta.url));

async function descend(makeInput: (run: HeadlessRun) => HeadlessInput) {
  const run = await createHeadlessRun({ mapId: 'first_descent', quality: 'medium', vehicle: 'runner', launchHour: FIRST_DESCENT_LAUNCH_HOUR });
  const passed: Array<{ id: string; skipped: boolean }> = [];
  runEvents(run.ctx.run).on('lesson-done', ({ id, skipped }) => passed.push({ id, skipped }));
  const input = makeInput(run);
  let finished = false;
  let respawns = 0;
  for (let attempt = 0; attempt < 3 && !finished; attempt += 1) {
    const result = runUntil(run, input, { maxFrames: 12_000 });
    finished = result.finished;
    if (result.stop !== 'wipeout') break;
    respawnHeadless(run);
    respawns += 1;
  }
  const complete = readHeadless(run, () => getLessonView(run.ctx.run).complete);
  const steps = run.clock.frame;
  run.dispose();
  return { finished, complete, passed, respawns, steps };
}

const taught = VEHICLES.runner.lessons;

describe('First Descent, the input scripts', () => {
  it.each(DEVICES)('%s: the script does every lesson and finishes', async (device) => {
    if (WRITE) {
      const rows: ScriptRow[] = [];
      await descend((run) => recordScript(createNamedPilot('cautious', run), device, rows));
      writeFileSync(fixture(device), scriptText(device, rows));
    }
    const script = parseInputScript(JSON.parse(readFileSync(fixture(device), 'utf8')));
    expect(script.device).toBe(device);
    const { finished, complete, passed, respawns, steps } = await descend(() => scriptedHeadlessInput(script));
    console.log(device, JSON.stringify({ finished, respawns, steps, passed }));
    expect(passed).toEqual(taught.map((id) => ({ id, skipped: false })));
    // The last lesson is getting out on purpose and coming back.
    expect(respawns).toBe(1);
    expect(complete).toBe(true);
    expect(finished).toBe(true);
  });
});
