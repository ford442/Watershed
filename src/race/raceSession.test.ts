/** Two race rooms against each other (#671): from the invite to the rematch, and every way it can end. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_ASSISTS } from '../systems/settings/access';
import { COUNTDOWN_MS } from './raceSession';
import { encodeRaceSignal } from './raceLink';
import { meet, SDP, SIDE, TERMS, twoPages } from '../testing/raceTestKit';

type Pages = ReturnType<typeof twoPages>;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Heartbeats for `ms`, with the line delivering. */
function pass({ clock, line }: Pages, ms: number, deliver = true): void {
  for (let t = 0; t < ms; t += 500) {
    clock.now += 500;
    vi.advanceTimersByTime(500);
    if (deliver) line.settle();
  }
}

function readyUp({ a, b, line }: Pages): void {
  b.setReady(true);
  line.settle();
  a.setReady(true);
  line.settle();
}

/** Both worlds up: the start is set. */
function start(pages: Pages): void {
  readyUp(pages);
  pages.a.worldReady('KEY');
  pages.b.worldReady('KEY');
  pages.line.settle();
}

describe('meeting', () => {
  it('goes from an invite and an answer to one lobby with one river in it', async () => {
    const pages = twoPages();
    await meet(pages);
    const [a, b] = [pages.a.getState(), pages.b.getState()];
    expect([a.phase, a.role, b.phase, b.role]).toEqual(['lobby', 'host', 'lobby', 'guest']);
    expect(b.terms).toEqual(TERMS);
    expect(a.friend).toEqual({ vehicle: 'runner', ready: false });
    expect([a.refusal, b.refusal]).toEqual([null, null]);
  });

  it('does not connect a page of another version, and says why', async () => {
    const pages = twoPages({ guest: { build: '17.zzz.zzz' } });
    pages.a.invite();
    await Promise.resolve();
    pages.b.open(pages.a.getState().link!);
    expect(pages.b.getState()).toMatchObject({ phase: 'idle', invite: null, problem: 'build' });
  });

  it('knows its own answer from another room’s, and a cut link from both', async () => {
    const { a } = twoPages();
    a.invite();
    await Promise.resolve();
    const stray = encodeRaceSignal({ kind: 'answer', room: '00000000', build: 'x', sdp: SDP });
    expect(a.awaits(stray)).toBe(false);
    a.open(stray);
    expect(a.getState()).toMatchObject({ phase: 'inviting', problem: 'other-room' });
    a.open('garbage');
    expect(a.getState().problem).toBe('damaged');
  });

  it('says so when the browser has no connections to give', () => {
    const { a } = twoPages({
      host: {
        createPeer: () => {
          throw new Error('no RTCPeerConnection');
        },
      },
    });
    a.invite();
    expect(a.getState()).toMatchObject({ phase: 'idle', problem: 'unsupported' });
  });
});

describe('the contract', () => {
  it('shows the reason on both screens, and takes no READY', async () => {
    const pages = twoPages({ guest: { resolve: () => ({ side: { ...SIDE, mapRevision: 'other000' }, river: null }) } });
    await meet(pages);
    expect(pages.b.getState().refusal).toEqual({ reason: 'map', by: 'me' });
    expect(pages.a.getState().refusal).toEqual({ reason: 'map', by: 'them' });
    readyUp(pages);
    expect(pages.a.getState().phase).toBe('lobby');
  });

  it('is judged again when the guest matches the host’s assists', async () => {
    let assists = { ...NO_ASSISTS, autoJump: true };
    const pages = twoPages({ guest: { assists: () => assists, resolve: (_t, _l, now) => ({ side: { ...SIDE, assists: now }, river: null }) } });
    await meet(pages);
    expect(pages.a.getState().refusal).toEqual({ reason: 'assists', by: 'them' });
    assists = NO_ASSISTS;
    pages.b.assistsChanged();
    pages.line.settle();
    expect([pages.a.getState().refusal, pages.b.getState().refusal]).toEqual([null, null]);
  });

  it('takes both players’ READY back when the river changes', async () => {
    const pages = twoPages();
    await meet(pages);
    pages.b.setReady(true);
    pages.line.settle();
    expect(pages.a.getState().friend?.ready).toBe(true);
    pages.a.setTerms({ ...TERMS, launchHour: 14 }, null);
    pages.line.settle();
    expect(pages.b.getState()).toMatchObject({ ready: false, terms: { launchHour: 14 } });
    expect(pages.a.getState().friend?.ready).toBe(false);
  });

  it('stops before the start when the two worlds came up different', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pages = twoPages();
    await meet(pages);
    readyUp(pages);
    pages.a.worldReady('KEY');
    pages.b.worldReady('OTHER');
    pages.line.settle();
    for (const page of [pages.a, pages.b]) expect(page.getState()).toMatchObject({ phase: 'lobby', refusal: { reason: 'key' } });
  });
});

describe('a race', () => {
  it('starts both at one moment, whatever their clocks read', async () => {
    const pages = twoPages({ skew: 40_000 });
    await meet(pages);
    pass(pages, 1_000);
    start(pages);
    expect(pages.a.startAt()).toBe(pages.clock.now + COUNTDOWN_MS);
    expect(pages.b.startAt()).toBe(pages.clock.now + 40_000 + COUNTDOWN_MS);
    expect(pages.b.getState()).toMatchObject({ phase: 'racing', race: 1 });
  });

  it('reads the same gap from both sides, and ends on the difference of the times', async () => {
    const pages = twoPages();
    const { a, b, line } = pages;
    await meet(pages);
    start(pages);
    expect(a.gap()).toBeNull();
    a.split(1, 5_000);
    b.split(1, 5_250);
    line.settle();
    expect(a.gap()).toEqual({ kind: 'split', gapMs: -250, segment: 1 });
    expect(b.gap()).toEqual({ kind: 'split', gapMs: 250, segment: 1 });
    a.split(1, 9_000); // back over a split already passed (a respawn): the first time stands
    a.finished(60_000, 'RECORD A');
    line.settle();
    expect(b.getState().theirs.finishMs).toBe(60_000);
    b.finished(61_500, 'RECORD B');
    line.settle();
    expect(a.gap()).toEqual({ kind: 'finish', gapMs: -1_500, segment: null });
    expect(a.getState()).toMatchObject({ phase: 'over', record: 'RECORD A' });
  });

  it('draws the friend’s boat from its poses, and not from the last race’s', async () => {
    const pages = twoPages();
    const { a, b, line, clock } = pages;
    await meet(pages);
    start(pages);
    const out = { px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, edge: 0 };
    for (let n = 1; n <= 60; n += 1) a.step(n, (n * 1_000) / 60, { px: 0, py: 0, pz: -n, qx: 0, qy: 0, qz: 0, qw: 1 });
    line.settle();
    expect(b.track().poseAt(clock.now + 5_000, out)?.pz).toBeCloseTo(-60, 3);
    expect(b.track().newestMs()).toBeCloseTo(1_000, 3);
  });

  it('is the same room for a rematch', async () => {
    const pages = twoPages();
    const { a, b, line } = pages;
    await meet(pages);
    start(pages);
    a.finished(60_000, 'A');
    b.finished(61_000, 'B');
    line.settle();
    a.returned();
    line.settle();
    expect(b.getState().phase).toBe('over'); // still reading the results
    b.returned();
    line.settle();
    start(pages);
    expect(a.getState()).toMatchObject({ phase: 'racing', race: 2, record: null, mine: { splits: [], finishMs: null } });
    expect(b.getState()).toMatchObject({ phase: 'racing', race: 2 });
    a.split(1, 4_000);
    line.settle();
    expect(b.getState().theirs.splits).toEqual([{ segment: 1, tMs: 4_000 }]);
  });
});

describe('when something goes wrong', () => {
  it('tells the friend of a pause, a tumble and a quit', async () => {
    const pages = twoPages();
    const { a, b, line } = pages;
    await meet(pages);
    start(pages);
    for (const standing of ['paused', 'racing', 'wipeout'] as const) {
      a.standing(standing);
      line.settle();
      expect(b.getState().theirs.standing).toBe(standing);
    }
    a.returned();
    line.settle();
    expect(a.getState().phase).toBe('lobby');
    expect(b.getState()).toMatchObject({ phase: 'racing', theirs: { standing: 'left' } });
  });

  it('goes on alone when the line is cut in a race, and leaves the room only after it', async () => {
    const pages = twoPages();
    const { a, line } = pages;
    await meet(pages);
    start(pages);
    line.cut();
    expect(a.getState()).toMatchObject({ phase: 'racing', line: 'lost', problem: 'lost' });
    a.split(1, 5_000);
    a.finished(60_000, 'RECORD');
    expect(a.getState()).toMatchObject({ phase: 'over', record: 'RECORD', mine: { finishMs: 60_000 } });
    a.returned();
    expect(a.getState()).toMatchObject({ phase: 'idle', line: 'lost' });
  });

  it('calls a start off when the line is cut before it, or a world never comes up', async () => {
    const cut = twoPages();
    await meet(cut);
    readyUp(cut);
    expect(cut.a.getState().phase).toBe('loading');
    cut.line.cut();
    expect(cut.a.getState()).toMatchObject({ phase: 'idle', problem: 'lost' });

    const pages = twoPages();
    await meet(pages);
    readyUp(pages);
    pages.b.standing('void');
    pages.line.settle();
    for (const page of [pages.a, pages.b]) expect(page.getState()).toMatchObject({ phase: 'lobby', problem: 'not-started' });
  });

  it('says a silent line is unsteady, takes it back, and gives it up in the end', async () => {
    const pages = twoPages();
    await meet(pages);
    start(pages);
    pass(pages, 4_000, false);
    expect(pages.a.getState().line).toBe('quiet');
    pages.line.settle();
    pass(pages, 1_000);
    expect(pages.a.getState().line).toBe('ok');
    pass(pages, 21_000, false);
    expect(pages.a.getState()).toMatchObject({ phase: 'racing', line: 'lost' });
  });

  it('does not take its own sleep for the friend’s silence', async () => {
    const pages = twoPages();
    await meet(pages);
    pages.clock.now += 30_000; // this page's thread was held (a world mounting)
    vi.advanceTimersByTime(500);
    expect(pages.a.getState().line).toBe('ok');
  });

  it('says goodbye when a player leaves the room', async () => {
    const pages = twoPages();
    await meet(pages);
    pages.b.leave();
    pages.line.settle();
    expect(pages.a.getState()).toMatchObject({ phase: 'idle', problem: 'gone' });
    expect(pages.b.getState()).toMatchObject({ phase: 'idle', problem: null });
  });

  it('ends a race’s claim when the settings change under it', async () => {
    const pages = twoPages();
    await meet(pages);
    start(pages);
    pages.a.standing('void');
    pages.line.settle();
    expect(pages.a.getState()).toMatchObject({ phase: 'over', mine: { standing: 'void' } });
    expect(pages.b.getState().theirs.standing).toBe('void');
  });
});
