import { describe, expect, it } from 'vitest';
import { boardKayak, capsizeDrive, createKayakRollState, stepKayakRoll, type KayakRollEvent, type KayakRollState } from './kayakRoll';
import { KAYAK_ROLL } from './kayakTuning';

const DT = 1 / 60;

/** Step `seconds`, returning the events in order. */
function run(s: KayakRollState, seconds: number, input: Partial<{ drive: number; snap: boolean; auto: boolean }> = {}) {
  const events: KayakRollEvent[] = [];
  for (let i = 0; i < Math.round(seconds / DT); i += 1) {
    const e = stepKayakRoll(s, { dt: DT, drive: 0, knock: 0, snap: false, auto: false, ...input });
    if (e) events.push(e);
  }
  return events;
}

function capsized(): KayakRollState {
  const s = createKayakRollState();
  const events: KayakRollEvent[] = [];
  while (s.phase === 'upright') {
    const e = stepKayakRoll(s, { dt: DT, drive: 4, knock: 0, snap: false, auto: false });
    if (e) events.push(e);
  }
  expect(events).toEqual(['cue', 'capsize']);
  return s;
}

describe('the roll machine', () => {
  it('cues before it capsizes, and only past a held lean', () => {
    const s = createKayakRollState();
    expect(run(s, 2, { drive: 0.5 })).toEqual([]);
    expect(s.phase).toBe('upright');
    capsized();
  });

  it('rolls up on a snap inside the window', () => {
    const s = capsized();
    expect(run(s, KAYAK_ROLL.SETUP_SEC + 0.1)).toEqual(['window']);
    expect(run(s, DT, { snap: true })).toEqual(['rolled']);
    expect(s.phase).toBe('upright');
    expect(s.lean).toBe(0);
  });

  it('goes overboard with no snap', () => {
    const s = capsized();
    expect(run(s, KAYAK_ROLL.SETUP_SEC + KAYAK_ROLL.WINDOW_SEC + 0.1)).toEqual(['window', 'overboard']);
    boardKayak(s);
    expect(s.phase).toBe('upright');
  });

  it('wastes an early snap', () => {
    const s = capsized();
    run(s, DT, { snap: true });
    run(s, KAYAK_ROLL.SETUP_SEC + 0.1);
    expect(run(s, KAYAK_ROLL.WINDOW_SEC, { snap: true })).toEqual(['overboard']);
  });

  it('rolls itself with the auto assist', () => {
    const s = capsized();
    expect(run(s, KAYAK_ROLL.SETUP_SEC + 0.2, { auto: true })).toEqual(['window', 'rolled']);
  });

  it('is safe edged toward where the water goes, and worst edged into it', () => {
    // Water pushing to the right.
    const into = Math.abs(capsizeDrive(3, 0, -1));
    const flat = Math.abs(capsizeDrive(3, 0, 0));
    const away = Math.abs(capsizeDrive(3, 0, 1));
    expect(into).toBeGreaterThan(flat);
    expect(away).toBeCloseTo(0, 9);
  });
});
