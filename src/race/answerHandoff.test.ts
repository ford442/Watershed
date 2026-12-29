/** An answer opened in the wrong tab (#671). Node's BroadcastChannel is the browser's. */
import { describe, expect, it, vi } from 'vitest';
import { handOver, onHandOver } from './answerHandoff';

describe('answerHandoff', () => {
  it('gives the link to the tab that waits for it, and to no other', async () => {
    const waiting = vi.fn();
    const other = vi.fn();
    const stops = [onHandOver((link) => link === 'mine', waiting), onHandOver(() => false, other)];
    await expect(handOver('mine')).resolves.toBe(true);
    expect(waiting).toHaveBeenCalledExactlyOnceWith('mine');
    expect(other).not.toHaveBeenCalled();
    for (const stop of stops) stop();
  });

  it('says so when no tab wants it', async () => {
    const stop = onHandOver(() => false, () => {});
    await expect(handOver('mine')).resolves.toBe(false);
    stop();
  });
});
