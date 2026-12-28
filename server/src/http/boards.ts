/**
 * boards.ts — reading the boards (#660 B). A blocked device's entries are left out everywhere, and
 * ranks are counted without them; equal times share an order by who was there first.
 */
import type { Db } from '../db/database.ts';
import type {
  LeagueBoardReply,
  LeagueEntry,
  LeagueRiverSummary,
  LeagueSubmissionReply,
  LeagueSubmissionStatus,
} from '../../../src/systems/runRecord/leagueContract.ts';

interface EntryRow {
  id: string;
  rank: number;
  name: string;
  time_ms: number;
  ghost: boolean;
  at: Date;
  mine: boolean;
}

/** The board's visible entries in order, ranked, as a subquery. */
const ranked = (sql: Db, boardId: string, device: string | null) => sql`
  select e.id, d.name, e.time_ms, e.ghost_blob is not null as ghost, e.created_at as at,
         coalesce(e.device_id = ${device}::uuid, false) as mine,
         row_number() over (order by e.time_ms, e.created_at, e.id)::int as rank
  from league.entries e join league.devices d on d.id = e.device_id
  where e.board_id = ${boardId} and d.blocked_at is null`;

const entryOf = (row: EntryRow): LeagueEntry => ({
  id: row.id,
  rank: row.rank,
  name: row.name,
  timeMs: row.time_ms,
  ghost: row.ghost,
  at: row.at.getTime(),
  mine: row.mine,
});

/** One page of a board in `season` (null: the open one). Null when there is no such season. */
export async function boardPage(
  sql: Db,
  { key, season, device, limit }: { key: string; season: number | null; device: string | null; limit: number },
): Promise<LeagueBoardReply | null> {
  const [s] = await sql<{ id: number; open: boolean }[]>`
    select id, closed_at is null as open from league.seasons where ${season === null ? sql`closed_at is null` : sql`id = ${season}`}`;
  if (!s) return null;
  const empty: LeagueBoardReply = { board: key, season: s.id, state: s.open ? 'open' : 'frozen', total: 0, entries: [], mine: null };
  const [board] = await sql<{ id: string }[]>`select id from league.boards where season_id = ${s.id} and key = ${key}`;
  if (!board) return empty;
  const rows = await sql<Array<EntryRow & { total: number }>>`
    with ranked as (${ranked(sql, board.id, device)})
    select ranked.*, (select count(*)::int from ranked) as total from ranked where rank <= ${limit} or mine order by rank`;
  const mine = rows.find((row) => row.mine && row.rank > limit);
  return {
    ...empty,
    total: rows[0]?.total ?? 0,
    entries: rows.filter((row) => row.rank <= limit).map(entryOf),
    mine: mine ? entryOf(mine) : null,
  };
}

/** Who `device` should race on the open season's board `key` (`LeagueRivalReply`). */
export async function rivalFor(sql: Db, key: string, device: string | null): Promise<LeagueEntry | null> {
  const [board] = await sql<{ id: string }[]>`
    select b.id from league.boards b join league.seasons s on s.id = b.season_id where s.closed_at is null and b.key = ${key}`;
  if (!board) return null;
  const [row] = await sql<EntryRow[]>`
    with ranked as (${ranked(sql, board.id, device)})
    select * from ranked
    where ghost and not mine and rank < coalesce((select rank from ranked where mine), 2147483647)
    order by rank desc limit 1`;
  return row ? entryOf(row) : null;
}

export async function riversOfWeek(sql: Db, week: string, limit: number): Promise<LeagueRiverSummary[]> {
  return sql<LeagueRiverSummary[]>`
    with boards as (
      select r.hash, r.name, b.period, b.key, count(*)::int as entries
      from league.boards b
      join league.seasons s on s.id = b.season_id and s.closed_at is null
      join league.rivers r on r.hash = b.river_hash and r.blocked_at is null
      join league.entries e on e.board_id = b.id
      join league.devices d on d.id = e.device_id and d.blocked_at is null
      where b.kind = 'river' and b.period = ${week}
      group by r.hash, r.name, b.period, b.key)
    select hash as river, name, period as week, sum(entries)::int as entries,
           json_agg(json_build_object('board', key, 'entries', entries) order by entries desc, key) as boards
    from boards group by hash, name, period
    order by sum(entries) desc, hash limit ${limit}`;
}

interface SubmissionStateRow {
  state: string;
  reason: string | null;
  verified: LeagueSubmissionReply['verified'];
  time_ms: number | null;
  best: boolean | null;
  board: string | null;
  board_id: string | null;
  season_id: number | null;
  entry_id: string | null;
}

/** Where a device's submission stands; null when it is not that device's. */
export async function submissionReply(sql: Db, id: string, device: string): Promise<LeagueSubmissionReply | null> {
  const [row] = await sql<SubmissionStateRow[]>`
    select s.state, s.reason, s.verified, s.time_ms, s.best, b.key as board, b.id as board_id, b.season_id, s.entry_id
    from league.submissions s
    left join league.entries e on e.id = s.entry_id
    left join league.boards b on b.id = e.board_id
    where s.id = ${id} and s.device_id = ${device}`;
  if (!row) return null;
  const status = async (): Promise<LeagueSubmissionStatus> => {
    switch (row.state) {
      case 'queued':
      case 'running':
        return { state: 'queued' };
      case 'unranked':
        return { state: 'unranked', reason: row.reason } as LeagueSubmissionStatus;
      case 'rejected':
        return { state: 'rejected', reason: row.reason } as LeagueSubmissionStatus;
      case 'ranked': {
        // The operator took the entry down since.
        if (row.board === null) return { state: 'unranked', reason: 'no_board' };
        const [place] = await sql<{ rank: number }[]>`
          with ranked as (${ranked(sql, row.board_id!, device)}) select rank from ranked where id = ${row.entry_id}`;
        return { state: 'ranked', board: row.board, season: row.season_id!, rank: place?.rank ?? 0, timeMs: row.time_ms!, best: row.best! };
      }
      default:
        return { state: 'failed' };
    }
  };
  return { id, status: await status(), verified: row.verified };
}
