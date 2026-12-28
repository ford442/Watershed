/** What leaves the Workshop (#658 C / D): a link only for the river Verify finished, by hash. */
import { describe, expect, it } from 'vitest';
import { createUserRiver } from '../../systems/map/userRiverSession';
import { openSharedRiver } from '../../systems/map/userRiverImport';
import { createBlankRiver } from '../workshopTemplates';
import type { VerifyAnswer } from '../verify/useVerifyRiver';
import { shareWorkshopRiver } from './shareWorkshopRiver';

const level = createBlankRiver();
const river = createUserRiver('draft', level);
const answer = (over: Partial<VerifyAnswer['result']> = {}, hash = river.hash): VerifyAnswer => ({
  status: 'done',
  level,
  hash,
  result: {
    finished: true,
    stop: 'finished',
    timeSec: 61,
    finishSegment: 4,
    furthestSegment: 4,
    deaths: [],
    deathsBySegment: {},
    trace: { legs: [], deaths: [], end: [0, 0, 0, 0] },
    hazards: { activated: 0, hits: 0, survived: 0 },
    steps: 1,
    wallMs: 1,
    ...over,
  },
});

describe('shareWorkshopRiver', () => {
  it('refuses a river with no Verify, a red one, or one for another revision', async () => {
    for (const bad of [null, answer({ finished: false, stop: 'stalled', timeSec: null }), answer({}, '00000000')]) {
      expect(await shareWorkshopRiver(river, bad)).toEqual({ kind: 'unverified' });
    }
  });

  it('links a green one with its stamp', async () => {
    const shared = await shareWorkshopRiver(river, answer());
    if (shared.kind !== 'link') throw new Error('a blank river fits a link');
    const opened = openSharedRiver(new URL(shared.url).hash);
    expect(opened?.river.hash).toBe(river.hash);
    expect(opened?.extras.verified).toEqual({ hash: river.hash, timeSec: 61 });
  });
});
