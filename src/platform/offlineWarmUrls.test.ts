import { describe, expect, it } from 'vitest';
import { missedByWorker } from './offlineWarmUrls';

describe('missedByWorker', () => {
  const origin = 'http://127.0.0.1:4181';

  it('takes a same-origin fetch no worker answered', () => {
    expect(missedByWorker({ name: `${origin}/assets/runRecordHarness-abc.js`, workerStart: 0 }, origin)).toBe(true);
  });

  it('skips a fetch the worker answered (it cached it through its route)', () => {
    expect(missedByWorker({ name: `${origin}/assets/runRecordHarness-abc.js`, workerStart: 12.5 }, origin)).toBe(false);
  });

  it('skips other origins, including one that only shares the prefix', () => {
    expect(missedByWorker({ name: 'https://cdn.example.com/x.js', workerStart: 0 }, origin)).toBe(false);
    expect(missedByWorker({ name: `${origin}0/assets/x.js`, workerStart: 0 }, origin)).toBe(false);
  });
});
