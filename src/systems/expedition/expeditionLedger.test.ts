import { beforeEach, describe, expect, it } from 'vitest';
import { storeRemove, storeSet } from '../persistence/store';
import { getBestDepth, getRiverDepth, recordDepth } from './expeditionLedger';

beforeEach(() => storeRemove('watershed.expedition'));

describe('expeditionLedger', () => {
  it('keeps the deepest run of a river and of its class, and which river that was', () => {
    recordDepth('expedition~v1:7', 3);
    recordDepth('expedition~v1:8', 5);
    recordDepth('expedition~v1:7', 2);
    expect(getRiverDepth('expedition~v1:7')).toBe(3);
    expect(getBestDepth('expedition~v1:7')).toEqual({ depth: 5, seed: 8 });
  });

  it('keeps assisted runs, vehicle classes and generator versions apart', () => {
    recordDepth('expedition~v1~a3:7', 9);
    recordDepth('expedition~v1~kayak:7', 8);
    recordDepth('expedition~v2:7', 7);
    expect(getBestDepth('expedition~v1:7')).toBeNull();
    expect(getBestDepth('expedition~v1~a3:1')).toEqual({ depth: 9, seed: 7 });
  });

  it('forgets old rivers, never the best depth', () => {
    recordDepth('expedition~v1:0', 12);
    for (let seed = 1; seed <= 60; seed += 1) recordDepth(`expedition~v1:${seed}`, 1);
    expect(getRiverDepth('expedition~v1:0')).toBeNull();
    expect(getRiverDepth('expedition~v1:60')).toBe(1);
    expect(getBestDepth('expedition~v1:0')).toEqual({ depth: 12, seed: 0 });
  });

  it('reads anything else as never having been', () => {
    for (const raw of ['', '{', '[]', '{"v":2}', '{"v":1,"best":{"expedition~v1":{"depth":"9"}},"rivers":3}']) {
      storeSet('watershed.expedition', raw);
      expect(getBestDepth('expedition~v1:1')).toBeNull();
    }
  });
});
