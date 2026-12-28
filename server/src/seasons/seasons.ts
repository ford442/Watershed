/**
 * seasons.ts — a sim change never re-ranks a board (#660 D).
 *
 * Every board belongs to a season, and a season is a set of builds whose runs may share a board.
 * A new build has to earn its way in: before it verifies anything for the boards, it re-verifies
 * the open boards' best entries (the records are kept for this), each judged exactly as if it had
 * been made on the new build. If every one comes out the same — verified, the same board, the
 * same time — the build joins the season. If any does not, the game changed: the season closes, its
 * boards freeze as they stand (a trigger in the database refuses any later write), and a new season
 * opens with the new build in it. Nothing is ever recomputed into a new order.
 *
 * The check is a sample (the best few of each board). What it can miss — a change only some later
 * run meets — is caught when that run arrives: the worker (verify/dispatcher.ts) lets a run onto a
 * board only if the newest build agrees with it, and an honest run from an older build of the same
 * season that the newest one disagrees with turns the season then.
 */
import type { Db } from '../db/database.ts';
import type { BlobStore } from '../blobs/blobStore.ts';
import type { BuildRegistry, VerifierBuild } from '../builds/registry.ts';
import { VerificationTimeout, type VerifierPool } from '../verify/pool.ts';
import {
  dailyBoardClosesAt,
  isoWeekKey,
  leagueBoardKey,
  type LeagueBoard,
  type LeagueBoardClaim,
} from '../../../src/systems/runRecord/leagueContract.ts';

export interface SeasonLog {
  info(obj: object, msg: string): void;
}

export interface SeasonDeps {
  sql: Db;
  blobs: BlobStore;
  pool: Pick<VerifierPool, 'run' | 'size'>;
  registry: BuildRegistry;
  /** Entries per open board to re-verify. */
  top: number;
  now: () => number;
  log: SeasonLog;
}

export type Admission = { build: string; season: number; opened: boolean; checked: number; difference: string | null };

interface CheckedEntry {
  id: string;
  board_key: string;
  kind: 'daily' | 'river';
  period: string;
  time_ms: number;
  record_blob: string;
  level_blob: string | null;
}

/** Is this board still taking runs? A closed one is history: a new build owes it nothing. */
export function boardIsOpen(kind: 'daily' | 'river', period: string, now: number): boolean {
  return kind === 'daily' ? now < dailyBoardClosesAt(period) : period >= isoWeekKey(now);
}

export async function openSeason(sql: Db): Promise<number | null> {
  const [row] = await sql<{ id: number }[]>`select id from league.seasons where closed_at is null`;
  return row?.id ?? null;
}

/** Close the open season (freezing its boards) and open the next with `build` in it. Returns the new season. */
export async function turnSeason(sql: Db, build: VerifierBuild, reason: string): Promise<number> {
  return sql.begin(async (tx) => {
    // The row lock is what an entry being written holds in share mode: it lands before, or is refused.
    const [open] = await tx<{ id: number }[]>`select id from league.seasons where closed_at is null for update`;
    if (open) {
      await tx`update league.seasons set closed_at = now() where id = ${open.id}`;
      await tx`update league.boards set frozen_at = now() where season_id = ${open.id} and frozen_at is null`;
    }
    const [next] = await tx<{ id: number }[]>`insert into league.seasons (reason) values (${reason}) returning id`;
    await admit(tx as unknown as Db, build, next!.id);
    return next!.id;
  });
}

async function admit(sql: Db, build: VerifierBuild, season: number): Promise<void> {
  await sql`
    insert into league.builds (key, season_id, abi, wasm, sim, commit)
    values (${build.key}, ${season}, ${build.abi}, ${build.wasm}, ${build.sim}, ${build.commit})
    on conflict (key) do update set season_id = excluded.season_id, admitted_at = now()`;
}

/** The board a claim lands on; a river's week is the service's to say. */
export const boardOf = (claim: LeagueBoardClaim, week: string): LeagueBoard => (claim.kind === 'daily' ? claim : { ...claim, week });

/** Re-verify one entry on `build`; null when it comes out as it stands, else what changed. */
async function recheck({ blobs, pool }: SeasonDeps, build: VerifierBuild, entry: CheckedEntry): Promise<string | null> {
  const where = `${entry.board_key} entry ${entry.id}`;
  const record = await blobs.get(entry.record_blob);
  if (record === null) throw new Error(`${where}: its record is missing from storage`);
  const level = entry.level_blob ? await blobs.get(entry.level_blob) : null;
  if (entry.level_blob && level === null) throw new Error(`${where}: its river is missing from storage`);
  try {
    const { result } = await pool.run(build.bundle, {
      kind: 'run',
      record,
      river: level === null ? null : (JSON.parse(level) as unknown),
      acrossBuilds: true,
    });
    if (result.kind !== 'run') throw new Error('the verifier answered another question');
    if (result.verdict !== 'verified') return `${where}: ${result.verdict} — ${result.reasons.slice(0, 3).join('; ')}`;
    if (!result.board || leagueBoardKey(boardOf(result.board, entry.period)) !== entry.board_key) return `${where}: no longer that board's run (${result.unranked ?? 'another board'})`;
    if (result.outcome?.timeMs !== entry.time_ms) return `${where}: ${entry.time_ms} ms became ${result.outcome?.timeMs} ms`;
    return null;
  } catch (error) {
    // A run the new build cannot finish in its allowance is a run it does not agree about.
    if (error instanceof VerificationTimeout) return `${where}: ${error.message}`;
    throw error;
  }
}

/** The first difference `build` makes to the open boards of `season`, and how many entries said so. */
export async function checkSeason(deps: SeasonDeps, build: VerifierBuild, season: number): Promise<{ checked: number; difference: string | null }> {
  const rows = await deps.sql<CheckedEntry[]>`
    select * from (
      select e.id, b.key as board_key, b.kind, b.period, e.time_ms, e.record_blob, r.level_blob,
             row_number() over (partition by e.board_id order by e.time_ms, e.created_at, e.id) as place
      from league.entries e
      join league.boards b on b.id = e.board_id
      left join league.rivers r on r.hash = b.river_hash
      where b.season_id = ${season} and b.frozen_at is null
    ) ranked
    where place <= ${deps.top}
    order by place, board_key`;
  const open = rows.filter((e) => boardIsOpen(e.kind, e.period, deps.now()));
  let checked = 0;
  let difference: string | null = null;
  // As many at once as the pool runs; the first difference settles it.
  let next = 0;
  await Promise.all(
    Array.from({ length: deps.pool.size }, async () => {
      while (difference === null && next < open.length) {
        const entry = open[next++]!;
        const found = await recheck(deps, build, entry);
        checked += 1;
        difference ??= found;
      }
    }),
  );
  return { checked, difference };
}

/**
 * Put every loaded build in a season, oldest first; runs at start, before anything is verified.
 * The newest build always ends up in the open one: after a rollback it is a build the service has
 * seen before, in a season that closed, and it goes through the same check again.
 */
export async function admitBuilds(deps: SeasonDeps): Promise<Admission[]> {
  const { sql, registry, log } = deps;
  const admissions: Admission[] = [];
  for (const build of [...registry.builds].reverse()) {
    const [known] = await sql<{ season_id: number }[]>`select season_id from league.builds where key = ${build.key}`;
    const season = await openSeason(sql);
    if (known && (build !== registry.builds[0] || known.season_id === season)) continue;
    if (season === null) {
      const first = await turnSeason(sql, build, 'first');
      admissions.push({ build: build.key, season: first, opened: true, checked: 0, difference: null });
      log.info({ build: build.key, season: first }, 'first season opened');
      continue;
    }
    const { checked, difference } = await checkSeason(deps, build, season);
    if (difference === null) {
      await admit(sql, build, season);
      admissions.push({ build: build.key, season, opened: false, checked, difference });
      log.info({ build: build.key, season, checked }, 'build joined the season');
    } else {
      const next = await turnSeason(sql, build, difference);
      admissions.push({ build: build.key, season: next, opened: true, checked, difference });
      log.info({ build: build.key, closed: season, season: next, checked, difference }, 'the game changed: new season');
    }
  }
  return admissions;
}
