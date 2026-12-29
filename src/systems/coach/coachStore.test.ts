/** The coach's memory: counts, the answered offer, the reset, and unreadable data. */
import { afterEach, describe, expect, it } from 'vitest';
import { storeRemove, storeSet } from '../persistence/store';
import { countTipShown, getCoachMemory, markOfferAnswered, resetCoachMemory, tipShownCount } from './coachStore';

afterEach(() => storeRemove('watershed.coach'));

describe('coach memory', () => {
  it('counts each tip and remembers the answered offer', () => {
    expect(getCoachMemory()).toEqual({ seen: {}, offered: false, taught: [] });
    countTipShown('roll');
    countTipShown('roll');
    markOfferAnswered('raft');
    markOfferAnswered('raft');
    expect(tipShownCount('roll')).toBe(2);
    expect(getCoachMemory()).toMatchObject({ offered: true, taught: ['raft'] });
  });

  it('forgets everything on reset', () => {
    countTipShown('cold');
    markOfferAnswered('kayak');
    resetCoachMemory();
    expect(getCoachMemory()).toEqual({ seen: {}, offered: false, taught: [] });
  });

  it('reads anything unreadable as a new profile', () => {
    for (const raw of ['{', '{"v":99,"offered":true}', 'null', '{"v":1,"seen":{"roll":-3},"taught":["submarine"]}']) {
      storeSet('watershed.coach', raw);
      expect(getCoachMemory()).toEqual({ seen: {}, offered: false, taught: [] });
    }
  });
});
