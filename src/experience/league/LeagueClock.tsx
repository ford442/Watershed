/**
 * LeagueClock — a league run on the run clock (experience/runClock/): what it reports goes to the
 * results screen (leagueRunStatus.ts) and, when it finished, into the submit queue (#660 C). Lazy,
 * and only in a build with a league (leagueClockChunk.ts); InnerExperience mounts it for a league run.
 */
import type { RefObject } from 'react';
import { getActiveUserRiver } from '../../systems/map/userRiverSession';
import { queueLeagueRun } from '../../systems/league/submitQueue';
import { RunClock } from '../runClock/RunClock';
import type { ClockedRunResult, RunClockStatus } from '../runClock/runClock';
import type { VehicleRigidBodyRef } from '../types';
import { setLeagueRunStatus } from './leagueRunStatus';

/** Into the submit queue, with the level of the player river it was on (the service has to have it to re-run it). */
export function submitClockedRun({ run, timeMs, startedAt, finishedAt }: ClockedRunResult): void {
  if (run === null) {
    setLeagueRunStatus({ state: 'void', reason: 'no-record' });
    return;
  }
  const river = getActiveUserRiver();
  const queued = queueLeagueRun({ run, timeMs, startedAt, finishedAt, river: river && JSON.stringify(river.level) });
  setLeagueRunStatus({ state: 'finished', queued });
}

export function reportLeagueRun(status: RunClockStatus): void {
  if (status.state === 'ready') return; // a league run has no one to wait for: 'racing' follows
  if (status.state === 'finished') submitClockedRun(status.result);
  else setLeagueRunStatus(status);
}

export function LeagueClock({ vehicleRef }: { vehicleRef: RefObject<VehicleRigidBodyRef | null> }) {
  return <RunClock vehicleRef={vehicleRef} report={reportLeagueRun} />;
}
