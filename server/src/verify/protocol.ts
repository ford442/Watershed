/**
 * protocol.ts — what the service and a verifier worker say to each other (#660 B).
 *
 * Types only: a verifier bundle from an older build speaks this too, for as long as it is in its
 * grace window. Add fields; do not change what one means.
 */
import type { LeagueRiverResult, LeagueRunJob, LeagueRunResult } from '../../../src/sim/headless/league/leagueJob';
import type { RunRecordBuild } from '../../../src/systems/runRecord/wsrunFile';

export type VerifierJob = { kind: 'describe' } | ({ kind: 'run' } & LeagueRunJob) | { kind: 'river'; level: unknown };

export type VerifierResult =
  | { kind: 'describe'; build: RunRecordBuild }
  | ({ kind: 'run' } & LeagueRunResult)
  | ({ kind: 'river' } & LeagueRiverResult);

export type VerifierMessage =
  | { type: 'steps'; steps: number }
  | { type: 'result'; result: VerifierResult }
  | { type: 'error'; message: string };

export type { LeagueRiverResult, LeagueRunResult, RunRecordBuild };
