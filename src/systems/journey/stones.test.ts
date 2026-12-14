import { STONE_RULES, countGoldSplits, stonesForRun, type StoneRun } from './stones';

const splits = (n: number, secPer = 10) =>
  Array.from({ length: n }, (_, i) => ({ segmentIndex: i, tSec: i * secPer }));

const run = (over: Partial<StoneRun> = {}): StoneRun => ({
  map: 'meander',
  finished: true,
  splits: splits(12),
  hazards: { survived: 0 },
  assistBits: 0,
  ...over,
});

describe('stonesForRun', () => {
  it('pays a finish, its distance and no-assist', () => {
    const award = stonesForRun(run(), { firstFinish: false });
    expect(award.lines.map((l) => [l.reason, l.stones])).toEqual([
      ['finish', STONE_RULES.finish],
      ['distance', 2],
      ['noAssist', STONE_RULES.noAssist],
    ]);
    expect(award.total).toBe(STONE_RULES.finish + 2 + STONE_RULES.noAssist);
  });

  it('adds the first-finish bonus once the context says so', () => {
    const award = stonesForRun(run(), { firstFinish: true });
    expect(award.lines.find((l) => l.reason === 'firstFinish')?.stones).toBe(STONE_RULES.firstFinish);
  });

  it('pays no finish, first-finish, no-assist or streak on a DNF; distance and hazards still count', () => {
    const award = stonesForRun(run({ finished: false, hazards: { survived: 1 } }), { firstFinish: true, dailyStreak: 3 });
    expect(award.lines.map((l) => l.reason)).toEqual(['distance', 'hazards']);
  });

  it('counts each segment once and caps distance', () => {
    const doubled = [...splits(10), ...splits(10)];
    expect(stonesForRun(run({ splits: doubled }), { firstFinish: false }).lines.find((l) => l.reason === 'distance')?.count).toBe(10);
    const long = stonesForRun(run({ splits: splits(400) }), { firstFinish: false });
    expect(long.lines.find((l) => l.reason === 'distance')?.stones).toBe(STONE_RULES.distanceCap);
  });

  it('pays gold splits against the PB that stood, capped', () => {
    const pb = splits(12, 12);
    const award = stonesForRun(run(), { firstFinish: false, previousSplits: pb });
    // Segment 0 is 0 s in both: not faster. 1..11 are faster.
    expect(countGoldSplits(run().splits, pb)).toBe(11);
    expect(award.lines.find((l) => l.reason === 'goldSplits')?.stones).toBe(STONE_RULES.goldSplitCap);
    expect(stonesForRun(run(), { firstFinish: false, previousSplits: null }).lines.some((l) => l.reason === 'goldSplits')).toBe(false);
  });

  it('pays hazards survived, capped', () => {
    expect(stonesForRun(run({ hazards: { survived: 2 } }), { firstFinish: false }).lines.find((l) => l.reason === 'hazards')?.stones).toBe(4);
    expect(stonesForRun(run({ hazards: { survived: 40 } }), { firstFinish: false }).lines.find((l) => l.reason === 'hazards')?.stones).toBe(STONE_RULES.hazardCap);
  });

  it('withholds no-assist from an assisted run', () => {
    expect(stonesForRun(run({ assistBits: 4 }), { firstFinish: false }).lines.some((l) => l.reason === 'noAssist')).toBe(false);
  });

  it('pays the daily streak up to a week', () => {
    expect(stonesForRun(run(), { firstFinish: false, dailyStreak: 3 }).lines.find((l) => l.reason === 'dailyStreak')?.stones).toBe(3);
    expect(stonesForRun(run(), { firstFinish: false, dailyStreak: 30 }).lines.find((l) => l.reason === 'dailyStreak')?.stones).toBe(STONE_RULES.dailyStreakCap);
  });

  it('is a pure function of its input', () => {
    const a = stonesForRun(run({ hazards: { survived: 1 } }), { firstFinish: true, dailyStreak: 2, previousSplits: splits(5, 20) });
    const b = stonesForRun(run({ hazards: { survived: 1 } }), { firstFinish: true, dailyStreak: 2, previousSplits: splits(5, 20) });
    expect(a).toEqual(b);
  });
});
