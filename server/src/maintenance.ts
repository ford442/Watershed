/**
 * maintenance.ts — what the service forgets, and when (docs/reference/LEAGUE_PRIVACY.md).
 */
import type { BlobStore } from './blobs/blobStore.ts';
import type { Db } from './db/database.ts';

/** A submission's row, and the record behind an entry of a closed board. */
export const KEEP_DAYS = 30;

/** River boards nobody is on, and the rivers nobody has sent a run on, gone with their levels. */
async function dropUnusedRivers(sql: Db): Promise<string[]> {
  return sql.begin(async (tx) => {
    await tx`
      delete from league.boards b where kind = 'river' and not exists (select 1 from league.entries e where e.board_id = b.id)`;
    // A blocked river stays, or its hash could be registered afresh.
    const rows = await tx<{ level_blob: string }[]>`
      delete from league.rivers r
      where blocked_at is null and created_at < now() - interval '1 hour'
        and not exists (select 1 from league.submissions s where s.river_hash = r.hash)
        and not exists (select 1 from league.boards b where b.river_hash = r.hash)
      returning level_blob`;
    return rows.map((r) => r.level_blob);
  });
}

/** Everything the service holds about a device. */
export async function eraseDevice(sql: Db, blobs: BlobStore, deviceId: string): Promise<void> {
  const paths = await sql.begin(async (tx) => {
    // Locked first: a run being placed right now lands before this and is erased, or finds no device.
    await tx`select 1 from league.devices where id = ${deviceId} for update`;
    const rows = await tx<{ record_blob: string | null; ghost_blob: string | null }[]>`
      select record_blob, ghost_blob from league.entries where device_id = ${deviceId}
      union all select record_blob, null from league.submissions where device_id = ${deviceId}`;
    await tx`delete from league.devices where id = ${deviceId}`;
    return rows.flatMap((r) => [r.record_blob, r.ghost_blob]).filter((p): p is string => p !== null);
  });
  await blobs.remove([...new Set([...paths, ...(await dropUnusedRivers(sql))])]);
}

/** One entry off its board, with what was kept for it. */
export async function removeEntry(sql: Db, blobs: BlobStore, entryId: string): Promise<boolean> {
  const [row] = await sql<{ record_blob: string | null; ghost_blob: string | null }[]>`
    delete from league.entries where id = ${entryId} returning record_blob, ghost_blob`;
  if (!row) return false;
  await blobs.remove([row.record_blob, row.ghost_blob].filter((p): p is string => p !== null));
  return true;
}

/** The daily sweep. */
export async function forgetOld(sql: Db, blobs: BlobStore): Promise<{ submissions: number; records: number }> {
  const submissions = await sql<{ record_blob: string | null }[]>`
    delete from league.submissions s
    where received_at < now() - ${KEEP_DAYS} * interval '1 day' and state not in ('queued', 'running')
    returning (select s.record_blob where not exists (select 1 from league.entries e where e.record_blob = s.record_blob)) as record_blob`;
  // The board's own period is over by then: a day's within three, a week's within seven.
  const records = await sql<{ record_blob: string }[]>`
    with old as (
      select e.id, e.record_blob from league.entries e join league.boards b on b.id = e.board_id
      where e.record_blob is not null and b.opened_at < now() - ${KEEP_DAYS + 7} * interval '1 day' for update of e)
    update league.entries e set record_blob = null from old where e.id = old.id returning old.record_blob`;
  const paths = [...submissions, ...records].map((r) => r.record_blob).filter((p): p is string => p !== null);
  await blobs.remove([...paths, ...(await dropUnusedRivers(sql))]);
  return { submissions: submissions.length, records: records.length };
}
