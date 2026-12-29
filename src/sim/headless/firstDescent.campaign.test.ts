/**
 * firstDescent.campaign.test.ts — the taught reach can be finished by doing what it asks, in every
 * vehicle, and teaches each vehicle the beats its registry row names.
 */
import { describe, expect, it } from 'vitest';
import { VEHICLES } from '../../vehicles/registry';
import { VEHICLE_KINDS } from '../../vehicles/vehicleKind';
import { FIRST_DESCENT_LAUNCH_HOUR } from '../../maps/first_descent';
import { runEvents } from '../../systems/events/GameEvents';
import { getLessonView } from '../../systems/lessons/lessonRun';
import { createHeadlessRun } from './createHeadlessRun';
import { createNamedPilot } from './pilots/registry';
import { runUntil } from './pilots/runUntil';
import { respawnHeadless } from './respawnHeadless';
import { readHeadless } from './stepHeadless';

async function descend(vehicle: (typeof VEHICLE_KINDS)[number]) {
  const run = await createHeadlessRun({ mapId: 'first_descent', vehicle, launchHour: FIRST_DESCENT_LAUNCH_HOUR });
  const passed: Array<{ id: string; skipped: boolean; segment: number }> = [];
  let rewinds = 0;
  let segment = 0;
  const events = runEvents(run.ctx.run);
  events.on('segment-enter', ({ segmentIndex }) => {
    segment = segmentIndex;
  });
  events.on('lesson-done', ({ id, skipped }) => passed.push({ id, skipped, segment }));
  events.on('lesson-rewind', () => {
    rewinds += 1;
  });
  const pilot = createNamedPilot('cautious', run);
  let finished = false;
  for (let attempt = 0; attempt < 4 && !finished; attempt += 1) {
    const result = runUntil(run, pilot, { maxFrames: 30_000 });
    finished = result.finished;
    if (result.stop !== 'wipeout') break;
    respawnHeadless(run);
  }
  const view = readHeadless(run, () => ({ ...getLessonView(run.ctx.run) }));
  run.dispose();
  return { finished, passed, rewinds, view, steps: run.clock.frame };
}

describe('First Descent, headless', () => {
  it.each(VEHICLE_KINDS)('%s: every beat its registry row names is done, none skipped', async (vehicle) => {
    const { finished, passed, view, rewinds, steps } = await descend(vehicle);
    console.log(vehicle, JSON.stringify({ finished, rewinds, steps, passed, index: view.index, total: view.total, up: view.lesson?.id }));
    expect(passed.map((p) => p.id)).toEqual([...VEHICLES[vehicle].lessons]);
    expect(passed.filter((p) => p.skipped)).toEqual([]);
    expect(view.complete).toBe(true);
    expect(finished).toBe(true);
  });
});
