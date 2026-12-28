/**
 * useLeague.ts — the league's stores as hooks, and the poll that keeps a visible run's state fresh.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { leagueClockChunk } from '../../experience/league/leagueClockChunk';
import { getLeagueDevice, isLeavingLeague, subscribeLeagueDevice } from '../../systems/league/leagueDevice';
import { flushLeagueRuns, getLeagueRuns, isLeagueRunSettled, subscribeLeagueRuns, type QueuedLeagueRun } from '../../systems/league/submitQueue';

/** A verification takes seconds; a queue of them, minutes. */
const POLL_MS = 4_000;

export const useLeagueDevice = () => useSyncExternalStore(subscribeLeagueDevice, getLeagueDevice, () => null);
export const useLeavingLeague = () => useSyncExternalStore(subscribeLeagueDevice, isLeavingLeague, () => false);

/** The queue, asked about for as long as something in it is undecided and this is on screen. */
export function useLeagueRuns(): readonly QueuedLeagueRun[] {
  const runs = useSyncExternalStore(subscribeLeagueRuns, getLeagueRuns);
  const open = runs.some((run) => !isLeagueRunSettled(run));
  useEffect(() => {
    if (!open) return undefined;
    void flushLeagueRuns();
    const timer = window.setInterval(() => void flushLeagueRuns(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [open]);
  return runs;
}

/** The league clock's chunk is here: a league run started now starts as one. */
export function useLeagueClockReady(): boolean {
  const [ready, setReady] = useState(() => leagueClockChunk?.get() != null);
  useEffect(() => {
    if (ready || !leagueClockChunk) return undefined;
    let live = true;
    leagueClockChunk.load().then(
      () => live && setReady(true),
      () => {}, // offline before it was ever cached: the button stays off
    );
    return () => {
      live = false;
    };
  }, [ready]);
  return ready;
}
