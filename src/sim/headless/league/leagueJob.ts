/**
 * leagueJob.ts — what one league verification does (#660 B).
 *
 * The verification service (server/) bundles this module, with everything it imports, once per
 * game build (`pnpm league:build`) and runs one job per worker thread. The service itself knows
 * nothing of the game: which board a run belongs to, whether a daily run is really that day's
 * river, whether a novice finishes a player's river — all of that is this build's to say, so a
 * run from last week's build is judged by last week's rules.
 *
 *   - `verifyLeagueRun`   re-simulates a `.wsrun` (verify/verifyRun.ts), names its board and,
 *                         for a finish with no respawn in it, writes the entry's `.wsghost` from
 *                         the re-simulated run — never from anything the client sent;
 *   - `verifyLeagueRiver` runs the novice pilot down a player's river: the Workshop's Verify, on
 *                         the server.
 *
 * `acrossBuilds` re-checks a record made on an older build against this one (the season check on a
 * build bump): its build stamp is replaced by this build's, everything else is compared as ever.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { assertLevelData } from '../../../maps/assertLevelData';
import { currentRunRecordBuild } from '../../../experience/runRecordFile';
import { simFingerprint } from '../../../experience/simTunables';
import { dailyRiverFor } from '../../../systems/daily/dailyRiver';
import { DEFAULT_RUN_CONDITIONS } from '../../../systems/journey/runSessionTypes';
import { DEFAULT_MAP_CONFIG } from '../../../systems/map/MapSystem';
import { createUserRiver, type UserRiver } from '../../../systems/map/userRiverSession';
import {
  isUtcDate,
  leagueLabel,
  LEAGUE_MAX_STEPS,
  LEAGUE_RIVER_NAME_MAX,
  type LeagueBoardClaim,
  type LeagueUnranked,
} from '../../../systems/runRecord/leagueContract';
import { parseWsRun, type RunOutcome, type RunRecordBuild, type RunRecordSetup } from '../../../systems/runRecord/wsrunFile';
import type { WatershedNativeModule } from '../../../systems/water/wasmAbi';
import { canonicalJson } from '../../../utils/canonicalJson';
import { pilotGhostJson } from '../report/pilotGhost';
import { runReport } from '../report/runReport';
import { verifyRunRecord } from '../verify/verifyRun';

/** The map behind every player river the league ranks (its fallback past the river's end; the Workshop's Verify uses it too). */
export const LEAGUE_RIVER_BACKING_MAP = 'meander';
/** Sim frames the novice gets to finish a river (as the Workshop's Verify). */
const RIVER_VERIFY_FRAMES = 24_000;

export interface LeagueRunJob {
  /** The `.wsrun` text. */
  record: string;
  /** The level of the player river it was run on, or null. */
  river: unknown;
  /** Judge a record made on another build as if it were made on this one (the season check). */
  acrossBuilds?: boolean;
}

export interface LeagueRunResult {
  verdict: 'verified' | 'mismatch' | 'refused';
  reasons: string[];
  build: RunRecordBuild;
  /** What the re-simulation found; null when refused. */
  outcome: RunOutcome | null;
  /** The board it belongs to, or null with `unranked` saying why. */
  board: LeagueBoardClaim | null;
  unranked: LeagueUnranked | null;
  /** The finish's `.wsghost`, on a ranked run with no respawn. */
  ghost: string | null;
  wallMs: number;
}

export interface LeagueRiverResult {
  /** Null when the level is not a river this build can run (`error` says why). */
  hash: string | null;
  name: string;
  /** The novice finished it. */
  verified: boolean;
  error: string | null;
  steps: number;
}

export interface LeagueJobHooks {
  native: WatershedNativeModule;
  /** The record parsed: how many steps are about to be simulated (the service sizes the CPU cap from it). */
  onSteps?: (steps: number) => void;
}

/** What this build is: the stamps a record must carry to be verified by it. */
export function leagueBuild(): RunRecordBuild {
  return currentRunRecordBuild(simFingerprint());
}

/** A player river from its level JSON, validated as an import is; throws with the validator's message. */
function leagueRiver(level: unknown): UserRiver {
  const checked = assertLevelData(level, 'river');
  if (!Array.isArray(checked.segments) || checked.segments.length === 0) throw new Error('That river has no segments.');
  return createUserRiver('league', checked);
}

const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);

/** The board a run belongs to, judged from its setup and what the re-simulation found. */
export function leagueBoardFor(setup: RunRecordSetup, outcome: RunOutcome): { board: LeagueBoardClaim } | { unranked: LeagueUnranked } {
  if (outcome.finishStep === null) return { unranked: 'no_finish' };
  if (setup.seed !== DEFAULT_MAP_CONFIG.seed) return { unranked: 'not_standard' };
  const cls = { vehicle: setup.vehicle, assists: setup.assists, launchHour: setup.launchHour };
  if (setup.river !== null) {
    const standard = setup.mapId === LEAGUE_RIVER_BACKING_MAP && same(setup.conditions, DEFAULT_RUN_CONDITIONS);
    return standard ? { board: { kind: 'river', river: setup.river, ...cls } } : { unranked: 'not_standard' };
  }
  const date = setup.conditions.dailyKey;
  if (date === undefined) return { unranked: 'no_board' };
  if (!isUtcDate(date)) return { unranked: 'not_the_daily' };
  const daily = dailyRiverFor(date);
  const itIs = setup.mapId === daily.mapId && setup.launchHour === daily.launchHour && same(setup.conditions, daily.conditions);
  return itIs ? { board: { kind: 'daily', date, ...cls } } : { unranked: 'not_the_daily' };
}

/** Re-simulate a record and say what it earned. Throws only on a fault of the verifier's own. */
export async function verifyLeagueRun(job: LeagueRunJob, { native, onSteps }: LeagueJobHooks): Promise<LeagueRunResult> {
  const build = leagueBuild();
  const refused = (reason: string): LeagueRunResult => ({
    verdict: 'refused',
    reasons: [reason],
    build,
    outcome: null,
    board: null,
    unranked: null,
    ghost: null,
    wallMs: 0,
  });
  const parsed = parseWsRun(job.record);
  if (!parsed.ok) return refused(`${parsed.reason}: ${parsed.message}`);
  const { steps } = parsed;
  if (steps.frames > LEAGUE_MAX_STEPS) return refused(`${steps.frames} steps: the league takes ${LEAGUE_MAX_STEPS}`);
  const file = job.acrossBuilds ? { ...parsed.file, build } : parsed.file;

  let river: UserRiver | undefined;
  if (file.setup.river !== null) {
    try {
      river = leagueRiver(job.river);
    } catch (error) {
      return refused(`the river does not load: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  onSteps?.(steps.frames);

  let ghost: string | null = null;
  const checked = await verifyRunRecord(file, steps, {
    native,
    ...(river ? { river } : {}),
    // A respawn restarts the ghost's clock: what is left is a ghost of the last leg, not of the run.
    onFinish: (run) => {
      if (file.respawns.length === 0) ghost = pilotGhostJson(run, 'league');
    },
  });
  const result = { verdict: checked.verdict, reasons: checked.reasons, build, outcome: checked.verified, wallMs: checked.wallMs };
  if (checked.verdict !== 'verified' || !checked.verified) return { ...result, board: null, unranked: null, ghost: null };
  const placed = leagueBoardFor(file.setup, checked.verified);
  return 'board' in placed
    ? { ...result, board: placed.board, unranked: null, ghost }
    : { ...result, board: null, unranked: placed.unranked, ghost: null };
}

/** The novice down a player's river: finished is what a community board asks for. */
export async function verifyLeagueRiver(level: unknown, { native, onSteps }: LeagueJobHooks): Promise<LeagueRiverResult> {
  let river: UserRiver;
  try {
    river = leagueRiver(level);
  } catch (error) {
    return { hash: null, name: '', verified: false, error: error instanceof Error ? error.message : String(error), steps: 0 };
  }
  onSteps?.(RIVER_VERIFY_FRAMES);
  const report = await runReport({ map: LEAGUE_RIVER_BACKING_MAP, pilot: 'novice', river, maxFrames: RIVER_VERIFY_FRAMES }, native);
  return { hash: river.hash, name: leagueLabel(river.label, LEAGUE_RIVER_NAME_MAX), verified: report.finished, error: null, steps: report.steps };
}
