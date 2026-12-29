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
import { readHeadless, scriptedHeadlessInput, type HeadlessInput } from './stepHeadless';

const WRITE = process.env['LESSON_ROUTES_WRITE'] === '1';
const DEVICES: readonly ScriptedDevice[] = ['keyboard-mouse', 'gamepad', 'touch'];

const fixture = (device: ScriptedDevice): string =>
  fileURLToPath(new URL(`../../../verification/fixtures/input/first_descent_${device === 'keyboard-mouse' ? 'keyboard' : device}.json`, import.meta.url));

/** A key is all or nothing; a pad's stick and a thumb's are not. */
const SHAPE: Readonly<Record<ScriptedDevice, { x: number; y: number }>> = {
  'keyboard-mouse': { x: 1, y: 1 },
  gamepad: { x: 0.78, y: 0.86 },
  touch: { x: 0.7, y: 0.92 },
};

type Row = number[];

const round = (v: number, step: number): number => Math.round(v / step) * step;
const tidy = (v: number): number => Number(v.toFixed(3));

/** The student over the cautious pilot, its stick shaped like `device`, every change written down. */
function recording(run: HeadlessRun, device: ScriptedDevice, rows: Row[]): HeadlessInput {
  const pilot = createNamedPilot('cautious', run);
  const shape = SHAPE[device];
  const look: [number, number] = [0, 0];
  let frame = 0;
  return {
    source: {
      id: 'scripted',
      poll(out, frameIdx, dtMs) {
        pilot.source.poll(out, frameIdx, dtMs);
        out.moveX = tidy(out.moveX * shape.x);
        out.moveY = tidy(out.moveY * shape.y);
        const [yaw, pitch] = pilot.look()!;
        look[0] = tidy(round(yaw, 0.02));
        look[1] = tidy(round(pitch, 0.02));
        const row = [frame, out.moveX, out.moveY, out.paddleL, out.paddleR, out.buttons, look[0], look[1]];
        const last = rows[rows.length - 1];
        if (!last || row.some((v, i) => i > 0 && v !== last[i])) rows.push(row);
        frame += 1;
      },
      dispose() {},
    },
    look: () => look,
  };
}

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
      const rows: Row[] = [];
      await descend((run) => recording(run, device, rows));
      // One row a line: a re-record reads as the frames that changed.
      const head = `{\n  "version": 1,\n  "dtMs": 16.6667,\n  "device": "${device}",\n  "frames": [\n`;
      writeFileSync(fixture(device), `${head}${rows.map((r) => `    ${JSON.stringify(r)}`).join(',\n')}\n  ]\n}\n`);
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
