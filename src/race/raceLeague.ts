/**
 * raceLeague.ts — a race that also goes to the Ghost League (#671, #660).
 *
 * A race run is on the same clock as a league run and leaves the same record, so a board can take
 * it. It is submitted only when the player ticked the box for it in the lobby
 * (ui/league/FriendRaceBox.tsx). A build with no league has none of this.
 */
import { LEAGUE_URL } from '../config/league';
import { leagueClockChunk } from '../experience/league/leagueClockChunk';
import { setLeagueRunStatus } from '../experience/league/leagueRunStatus';
import type { ClockedRunResult } from '../experience/runClock/runClock';
import type { RaceTerms } from './raceContract';

let wanted = false;

/** The boards take Today's River and players' rivers (systems/runRecord/leagueContract.ts). */
export const hasBoard = (terms: RaceTerms): boolean => terms.river !== null || terms.conditions.dailyKey !== undefined;

export const wantsTheBoard = (): boolean => wanted;
export function wantTheBoard(on: boolean): void {
  wanted = on;
}

/** The race's run is over: to the board with it, if that was asked for. The results' league line starts from nothing either way. */
export function submitRaceRun(result: ClockedRunResult, terms: RaceTerms | null): void {
  if (LEAGUE_URL === '') return;
  setLeagueRunStatus({ state: 'none' });
  if (wanted && terms && hasBoard(terms)) leagueClockChunk?.get()?.submitClockedRun(result);
}
