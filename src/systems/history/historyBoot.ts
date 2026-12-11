/**
 * historyBoot.ts — the boot path's two-function face of the run history.
 *
 * The tally's listeners and the entry builder (historyTally.ts) are a lazy chunk: nothing about
 * a history is needed until a run is under way, so the entry carries only these hooks. The chunk
 * is fetched when the scene mounts (`initHistoryTally`), long before a first wipeout or finish; a
 * finish that somehow beats it waits for the fetch rather than being dropped.
 */
import { lazyModule } from '../../utils/lazyModule';
import type { RunSplitEntry } from '../ghost/ghostCodec';

const tally = lazyModule(() => import('./historyTally'));

/** Wire the tally (call once at scene mount, beside the stone tally's). */
export function initHistoryTally(): void {
  tally.load().then(
    (m) => m.initHistoryTally(),
    (err: unknown) => console.warn('[History] the run tally did not load', err),
  );
}

/** Bank a finish into the history (the finish commit calls this, before anything resets). */
export function queueFinishHistory(mapId: string, timeMs: number, splits: ReadonlyArray<RunSplitEntry>): void {
  const m = tally.get();
  if (m) {
    m.queueFinishHistory(mapId, timeMs, splits);
    return;
  }
  tally.load().then(
    (loaded) => loaded.queueFinishHistory(mapId, timeMs, splits),
    (err: unknown) => console.warn('[History] could not save this run', err),
  );
}
