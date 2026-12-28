/**
 * admin.ts — the operator's commands (docs/reference/LEAGUE_SERVICE.md, "Moderation").
 *
 *   node server/src/admin.ts status               seasons, builds, queue, recent failures
 *   node server/src/admin.ts entry <entry id>     what an entry is, and its submission's detail
 *   node server/src/admin.ts remove <entry id>    take one entry down
 *   node server/src/admin.ts block <entry id>     block the device behind an entry (all its entries hide)
 *   node server/src/admin.ts unblock <entry id>
 *   node server/src/admin.ts block-river <hash>   take a river and its boards out of the lists
 *   node server/src/admin.ts unblock-river <hash>
 *   node server/src/admin.ts retry <submission>   queue a `failed` submission again
 */
import { openBlobStore } from './blobs/blobStore.ts';
import { readConfig } from './config.ts';
import { connect } from './db/database.ts';
import { removeEntry } from './maintenance.ts';

const [command, id] = process.argv.slice(2);
const config = readConfig();
const sql = connect(config, 1);

const need = (): string => {
  if (!id) throw new Error(`${command} needs an id`);
  return id;
};
const said = (count: number, done: string): void => {
  if (count === 0) throw new Error('nothing matched');
  console.log(done);
};

const COMMANDS: Record<string, () => Promise<void>> = {
  async status() {
    console.table(await sql`select id, opened_at, closed_at, reason from league.seasons order by id desc limit 5`);
    console.table(await sql`select key, season_id, abi, wasm, sim, commit, admitted_at from league.builds order by admitted_at desc limit 10`);
    console.table(await sql`
      select state, reason, count(*)::int, round(avg(cpu_ms))::int as avg_cpu_ms, round(avg(cpu_ms / (steps / 3600.0)))::int as cpu_ms_per_run_minute
      from league.submissions where received_at > now() - interval '7 days' group by state, reason order by state, reason`);
    console.table(await sql`select id, received_at, attempts, left(detail, 120) as detail from league.submissions where state = 'failed' order by received_at desc limit 10`);
  },
  async entry() {
    const [row] = await sql`
      select e.id, b.key as board, b.season_id, d.name, d.blocked_at, e.time_ms, e.quality, e.build_key, e.created_at, e.record_blob, e.ghost_blob,
             s.id as submission, s.started_at, s.finished_at, s.steps
      from league.entries e join league.boards b on b.id = e.board_id join league.devices d on d.id = e.device_id
      left join league.submissions s on s.id = e.submission_id where e.id = ${need()}`;
    if (!row) throw new Error('nothing matched');
    console.log(row);
  },
  async remove() {
    said(Number(await removeEntry(sql, openBlobStore(config.blobs), need())), 'removed');
  },
  async block() {
    const rows = await sql`
      update league.devices set blocked_at = now() where id = (select device_id from league.entries where id = ${need()}) returning name`;
    said(rows.length, `blocked ${rows[0]?.['name']}`);
  },
  async unblock() {
    const rows = await sql`
      update league.devices set blocked_at = null where id = (select device_id from league.entries where id = ${need()}) returning name`;
    said(rows.length, `unblocked ${rows[0]?.['name']}`);
  },
  async 'block-river'() {
    said((await sql`update league.rivers set blocked_at = now() where hash = ${need()} returning hash`).length, 'river blocked');
  },
  async 'unblock-river'() {
    said((await sql`update league.rivers set blocked_at = null where hash = ${need()} returning hash`).length, 'river unblocked');
  },
  async retry() {
    const rows = await sql`
      update league.submissions set state = 'queued', attempts = 0, leased_until = null
      where id = ${need()} and state = 'failed' and record_blob is not null returning id`;
    said(rows.length, 'queued again');
  },
};

try {
  const run = command === undefined ? undefined : COMMANDS[command];
  if (!run) throw new Error(`commands: ${Object.keys(COMMANDS).join(', ')}`);
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
