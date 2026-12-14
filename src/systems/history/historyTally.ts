/**
 * historyTally.ts — the page's half of the run history.
 *
 * On the boot path and kept small: a per-run tally of wipeouts by segment and of the
 * hazards the run outlived or was hit by, and the two moments that turn it into a
 * history entry — a finish (`queueFinishHistory`, called by runFinish.commitTimedFinish)
 * and a run that ended without one (a DNF, flushed when the next run starts or the
 * page is hidden). The entry's rules and the store load lazily, on the first flush.
 *
 * Only a player's own campaign or Today's River run is recorded — the same gate as
 * River Stones (`runEarnsStones`): a replay, a scripted run and a player's river
 * never enter the history.
 */
import { gameEvents } from '../events/GameEvents';
import { useGameStore } from '../GameState';
import { defineRunState } from '../../sim/core/runScope';
import { getRunAssistBits } from '../settings/accessRuntime';
import { runEarnsStones } from '../journey/finishStones';
import { getActiveLaunchHour, getRunSession } from '../journey/runSession';
import { wallClockEpochMs } from '../../utils/wallClock';
import type { RunSplitEntry } from '../ghost/ghostCodec';
import type { HistoryEntry } from './runHistory';

interface MapTally {
  deaths: Map<number, number>;
  activated: Set<string>;
  hit: Set<string>;
  /** Furthest segment reached, so a DNF with no death still counts as a run. */
  furthest: number;
}

const tally = defineRunState('history-tally', () => ({
  /** The run session the tally belongs to: a new one flushes the old as a DNF. */
  runId: -1,
  maps: new Map<string, MapTally>(),
  listening: false,
}));

function mapTally(mapId: string): MapTally {
  const t = tally();
  let m = t.maps.get(mapId);
  if (!m) {
    m = { deaths: new Map(), activated: new Set(), hit: new Set(), furthest: 0 };
    t.maps.set(mapId, m);
  }
  return m;
}

function buildEntry(
  m: MapTally,
  outcome: HistoryEntry['outcome'],
  timeMs: number,
  splits: ReadonlyArray<RunSplitEntry>,
): HistoryEntry {
  const survived = [...m.activated].filter((id) => !m.hit.has(id)).length;
  const entry: HistoryEntry = {
    at: wallClockEpochMs(),
    outcome,
    vehicle: useGameStore.getState().vehicleType === 'raft' ? 'raft' : 'runner',
    timeMs: Math.max(0, Math.round(timeMs)),
    launchHour: getActiveLaunchHour(),
    assists: getRunAssistBits(),
    splits: splits.map((s): [number, number] => [s.segmentIndex, Math.round(s.tMs)]),
    deaths: [...m.deaths.entries()].sort((a, b) => a[0] - b[0]),
    hazardHits: m.hit.size,
    hazardsSurvived: survived,
  };
  const daily = getRunSession()?.conditions.dailyKey;
  if (daily) entry.daily = daily;
  return entry;
}

function save(mapId: string, entry: HistoryEntry): void {
  void import('./historyStore').then(
    (s) => s.recordHistoryEntry(mapId, entry),
    (err: unknown) => console.warn('[History] could not save this run', err),
  );
}

/** A run that began since the tally was kept: its predecessor ended without a finish. */
function syncRun(): void {
  const t = tally();
  const runId = getRunSession()?.runId ?? -1;
  if (runId === t.runId) return;
  flushPendingHistory();
  t.runId = runId;
}

/** Save what is tallied as DNF entries (a run with deaths or progress and no finish). */
export function flushPendingHistory(): void {
  const t = tally();
  const earns = runEarnsStones();
  for (const [mapId, m] of t.maps) {
    if (earns && (m.deaths.size > 0 || m.furthest > 0)) save(mapId, buildEntry(m, 'dnf', 0, []));
  }
  t.maps.clear();
}

/** Wire the tally (call once at app boot, beside the stone tally's). */
export function initHistoryTally(): void {
  const t = tally();
  if (t.listening) return;
  t.listening = true;
  gameEvents.on('hazard-phase', ({ hazardId, phase }) => {
    if (phase !== 'active') return;
    syncRun();
    mapTally(getRunSession()?.mapId ?? '').activated.add(hazardId);
  });
  gameEvents.on('hazard-hit', ({ hazardId }) => {
    syncRun();
    mapTally(getRunSession()?.mapId ?? '').hit.add(hazardId);
  });
  gameEvents.on('segment-enter', ({ segmentIndex }) => {
    syncRun();
    const m = mapTally(getRunSession()?.mapId ?? '');
    m.furthest = Math.max(m.furthest, segmentIndex);
  });
  gameEvents.on('watershed-run-reset', () => syncRun());
  // One death per wipeout: the latch going up, on the segment the player was in.
  useGameStore.subscribe((state, prev) => {
    if (!state.isWipeout || prev.isWipeout) return;
    syncRun();
    const m = mapTally(getRunSession()?.mapId ?? '');
    m.deaths.set(state.currentSegmentIndex, (m.deaths.get(state.currentSegmentIndex) ?? 0) + 1);
  });
  if (typeof window !== 'undefined') {
    // The tab closing is a run that will never finish: keep what it tallied. Hiding the tab is not
    // (alt-tab mid-run), so it does not flush.
    window.addEventListener('pagehide', flushPendingHistory);
  }
}

/**
 * Bank a finish: the time, the splits, the deaths and hazards tallied so far. Called
 * synchronously by the finish commit, before anything resets.
 */
export function queueFinishHistory(mapId: string, timeMs: number, splits: ReadonlyArray<RunSplitEntry>): void {
  if (!runEarnsStones()) return;
  syncRun();
  const t = tally();
  const m = mapTally(mapId);
  save(mapId, buildEntry(m, 'finish', timeMs, splits));
  t.maps.delete(mapId);
}
