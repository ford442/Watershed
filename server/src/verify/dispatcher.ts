/**
 * dispatcher.ts — the queue's worker: a submission in, an entry or a reason out (#660 B).
 *
 * The queue is the `submissions` table. A slot of the pool takes the oldest waiting row with
 * `for update skip locked` and a lease it renews while the verification runs, so a restart (or a
 * second instance) picks up what a dead process was holding; after three tries a row is `failed`,
 * the service's fault and not the run's.
 *
 * What a run has to pass, in order:
 *
 *   1. the newest build re-simulates it to its claim. That alone puts it on a board: one board
 *      never holds times from two games;
 *   2. if not, an older build still in its grace window does: an honest run, made on a page from
 *      before a deploy. It is refused as `season_closed` — and if that older build was of this
 *      same season, the two builds have just been shown to disagree, so the season turns
 *      (seasons/seasons.ts);
 *   3. no build does: `mismatch`, `refused` or `too_slow`.
 *
 * The time, the splits and the ghost on the board are the re-simulation's own.
 */
import type { BlobStore } from '../blobs/blobStore.ts';
import type { BuildRegistry, VerifierBuild } from '../builds/registry.ts';
import type { Db } from '../db/database.ts';
import { boardIsOpen, boardOf, openSeason, turnSeason, type SeasonLog } from '../seasons/seasons.ts';
import {
  isoWeekKey,
  leagueBoardKey,
  type LeagueBoardClaim,
  type LeagueRejection,
  type LeagueUnranked,
} from '../../../src/systems/runRecord/leagueContract.ts';
import { VerificationTimeout, type VerifierPool } from './pool.ts';
import type { LeagueRunResult, LeagueRiverResult } from './protocol.ts';

const LEASE = '3 minutes';
const LEASE_RENEW_MS = 60_000;
const MAX_ATTEMPTS = 3;
const IDLE_POLL_MS = 5_000;
/** `detail` is for the operator: enough to see what differed. */
const DETAIL_CHARS = 1000;

export interface DispatcherLog extends SeasonLog {
  error(obj: object, msg: string): void;
}

export interface DispatcherDeps {
  sql: Db;
  blobs: BlobStore;
  pool: Pick<VerifierPool, 'run' | 'size'>;
  registry: BuildRegistry;
  now: () => number;
  log: DispatcherLog;
}

interface SubmissionRow {
  id: string;
  device_id: string;
  digest: Buffer;
  received_at: Date;
  steps: number;
  abi: number;
  wasm: string;
  sim: string;
  quality: string;
  record_blob: string;
  river_hash: string | null;
  attempts: number;
}

interface RiverRow {
  hash: string;
  level_blob: string;
  verified: boolean | null;
  blocked_at: Date | null;
}

type Checked = Omit<LeagueRunResult, 'verdict'> & { verdict: LeagueRunResult['verdict'] | 'too_slow' };

export type Settled =
  | { state: 'ranked'; entryId: string; timeMs: number; best: boolean }
  | { state: 'unranked'; reason: LeagueUnranked }
  | { state: 'rejected'; reason: LeagueRejection };

/** Another instance has moved the boards on to a build this one does not have. */
class Superseded extends Error {}

export class Dispatcher {
  private readonly deps: DispatcherDeps;
  /** Set once this instance's newest build may no longer write: it takes nothing more. */
  superseded = false;
  private readonly slots: Promise<void>[] = [];
  private stopping = false;
  private wakers: Array<() => void> = [];

  constructor(deps: DispatcherDeps) {
    this.deps = deps;
  }

  start(): void {
    for (let i = 0; i < this.deps.pool.size; i += 1) this.slots.push(this.slot());
  }

  /** A submission arrived: an idle slot need not wait out its poll. */
  wake(): void {
    for (const waker of this.wakers.splice(0)) waker();
  }

  /** Take nothing more, and wait for what is running (the caller closes the pool to cut that short). */
  async stop(): Promise<void> {
    this.stopping = true;
    this.wake();
    await Promise.all(this.slots);
  }

  private async slot(): Promise<void> {
    while (!this.stopping && !this.superseded) {
      let row: SubmissionRow | null = null;
      try {
        row = await this.take();
        if (row) await this.process(row);
      } catch (error) {
        this.deps.log.error({ err: error, submission: row?.id }, 'verification failed');
        // A taken row goes back when its lease runs out; the database being down is waited out.
        if (!row) await this.idle();
      }
      if (!row && !this.stopping) await this.idle();
    }
  }

  private idle(): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(done, IDLE_POLL_MS);
      this.wakers.push(() => {
        clearTimeout(timer);
        done();
      });
    });
  }

  /** The oldest submission nobody holds, leased to this slot. */
  async take(): Promise<SubmissionRow | null> {
    const { sql } = this.deps;
    // Rows whose every try died with the process that held them.
    await sql`
      update league.submissions set state = 'failed', leased_until = null
      where state = 'running' and leased_until < now() and attempts >= ${MAX_ATTEMPTS}`;
    const [row] = await sql<SubmissionRow[]>`
      update league.submissions set state = 'running', attempts = attempts + 1, leased_until = now() + ${LEASE}::interval
      where id = (
        select id from league.submissions
        where state = 'queued' or (state = 'running' and leased_until < now())
        order by received_at for update skip locked limit 1)
      returning id, device_id, digest, received_at, steps, abi, wasm, sim, quality, record_blob, river_hash, attempts`;
    return row ?? null;
  }

  /** Verify a taken submission and settle it. */
  async process(row: SubmissionRow): Promise<Settled | null> {
    const { sql, log } = this.deps;
    const renew = setInterval(() => {
      sql`update league.submissions set leased_until = now() + ${LEASE}::interval where id = ${row.id} and state = 'running'`.catch(
        (error: unknown) => log.error({ err: error, submission: row.id }, 'lease not renewed'),
      );
    }, LEASE_RENEW_MS);
    const meter = { cpuMs: 0 };
    try {
      const { settled, checked, build } = await this.judge(row, meter);
      await this.settle(row, settled, checked, build, meter.cpuMs);
      log.info({ submission: row.id, ...settled, steps: row.steps, cpuMs: Math.round(meter.cpuMs), build: build?.key }, 'verified');
      return settled;
    } catch (error) {
      if (error instanceof Superseded) {
        this.superseded = true;
        log.error({ err: error }, 'superseded: this instance stops verifying');
      }
      if (this.stopping || error instanceof Superseded) {
        // Cut short by this instance's end, not by the run: it is first in line again, with its try back.
        await sql`update league.submissions set state = 'queued', leased_until = null, attempts = attempts - 1 where id = ${row.id}`;
        return null;
      }
      const spent = row.attempts >= MAX_ATTEMPTS;
      await sql`
        update league.submissions
        set state = ${spent ? 'failed' : 'queued'}, leased_until = null, cpu_ms = cpu_ms + ${Math.round(meter.cpuMs)},
            detail = ${String(error).slice(0, DETAIL_CHARS)}
        where id = ${row.id}`;
      log.error({ err: error, submission: row.id, attempt: row.attempts }, 'verification failed');
      return null;
    } finally {
      clearInterval(renew);
    }
  }

  private async judge(
    row: SubmissionRow,
    meter: { cpuMs: number },
  ): Promise<{ settled: Settled; checked: Checked; build: VerifierBuild | null }> {
    const { sql, blobs, registry, log } = this.deps;
    const record = await blobs.get(row.record_blob);
    if (record === null) throw new Error('the record is missing from storage');
    const newest = registry.builds[0];
    if (!newest) throw new Error('no verifier build is loaded');

    const [river] = row.river_hash
      ? await sql<RiverRow[]>`select hash, level_blob, verified, blocked_at from league.rivers where hash = ${row.river_hash}`
      : [];
    const levelText = river ? await blobs.get(river.level_blob) : null;
    if (river && levelText === null) throw new Error('the river is missing from storage');
    const level = levelText === null ? null : (JSON.parse(levelText) as unknown);
    const run = (build: VerifierBuild, acrossBuilds: boolean) => this.runOn(build, { record, river: level, acrossBuilds }, meter);

    const candidates = registry.candidates(row);
    // A stamp the newest build shares is held to it; one it does not is replaced, and the record judged all the same.
    const byNewest = await run(newest, !candidates.includes(newest));
    if (byNewest.verdict === 'verified') {
      return { settled: await this.place(row, byNewest, newest, river ?? null, level, meter), checked: byNewest, build: newest };
    }
    const found = [byNewest];
    for (const older of candidates.filter((b) => b !== newest)) {
      const checked = await run(older, false);
      found.push(checked);
      if (checked.verdict !== 'verified') continue;
      const [known] = await sql<{ season_id: number }[]>`select season_id from league.builds where key = ${older.key}`;
      const open = await openSeason(sql);
      if (known && known.season_id === open && byNewest.verdict !== 'too_slow') {
        const difference = `submission ${row.id}, verified on ${older.key}: ${byNewest.reasons.slice(0, 3).join('; ')}`;
        const season = await turnSeason(sql, newest, difference);
        log.info({ build: newest.key, closed: open, season, difference }, 'two builds of one season disagree: new season');
      }
      return { settled: { state: 'rejected', reason: 'season_closed' }, checked, build: older };
    }
    // The run's own build is past its grace: nothing here can tell an honest old run from a false one.
    const own = candidates.length === 0 ? 'season_closed' : null;
    const worst = (['too_slow', 'mismatch', 'refused'] as const).find((v) => found.some((c) => c.verdict === v))!;
    return { settled: { state: 'rejected', reason: own ?? worst }, checked: found.find((c) => c.verdict === worst)!, build: null };
  }

  private async runOn(
    build: VerifierBuild,
    job: { record: string; river: unknown; acrossBuilds: boolean },
    meter: { cpuMs: number },
  ): Promise<Checked> {
    try {
      const { result, cpuMs } = await this.deps.pool.run(build.bundle, { kind: 'run', ...job });
      meter.cpuMs += cpuMs;
      if (result.kind !== 'run') throw new Error('the verifier answered another question');
      return result;
    } catch (error) {
      if (!(error instanceof VerificationTimeout)) throw error;
      meter.cpuMs += error.cpuMs;
      const { abi, wasm, sim, key: identity } = build;
      return { verdict: 'too_slow', reasons: [error.message], build: { identity, abi, wasm, sim }, outcome: null, board: null, unranked: null, ghost: null, wallMs: 0 };
    }
  }

  /** Where a verified run goes. */
  private async place(
    row: SubmissionRow,
    checked: Checked,
    build: VerifierBuild,
    river: RiverRow | null,
    level: unknown,
    meter: { cpuMs: number },
  ): Promise<Settled> {
    const unranked = (reason: LeagueUnranked): Settled => ({ state: 'unranked', reason });
    if (!checked.board) return unranked(checked.unranked ?? 'no_board');
    const received = row.received_at.getTime();
    const week = isoWeekKey(received);
    const { board } = checked;
    const now = Math.min(received, this.deps.now());
    // Closed when it arrived: time spent in the queue is not the player's.
    if (!boardIsOpen(board.kind, board.kind === 'daily' ? board.date : week, now)) return unranked('board_closed');
    if (board.kind === 'river') {
      if (!river || river.hash !== board.river || river.blocked_at) return unranked('no_board');
      if (!(river.verified ?? (await this.verifyRiver(river, level, build, meter)))) return unranked('river_not_verified');
    }
    return this.enter(row, checked, build, board, week);
  }

  /** The novice down the river, once per river. */
  private async verifyRiver(river: RiverRow, level: unknown, build: VerifierBuild, meter: { cpuMs: number }): Promise<boolean> {
    let answer: Pick<LeagueRiverResult, 'verified' | 'name'>;
    try {
      const { result, cpuMs } = await this.deps.pool.run(build.bundle, { kind: 'river', level });
      meter.cpuMs += cpuMs;
      if (result.kind !== 'river') throw new Error('the verifier answered another question');
      answer = result;
    } catch (error) {
      if (!(error instanceof VerificationTimeout)) throw error;
      meter.cpuMs += error.cpuMs;
      answer = { verified: false, name: '' };
    }
    await this.deps.sql`
      update league.rivers set verified = ${answer.verified}, verified_build = ${build.key}, name = ${answer.name || river.hash}
      where hash = ${river.hash}`;
    return answer.verified;
  }

  /** Put a verified run on its board, if it is the device's best there. */
  private async enter(row: SubmissionRow, checked: Checked, build: VerifierBuild, claim: LeagueBoardClaim, week: string): Promise<Settled> {
    const { sql, blobs } = this.deps;
    const board = boardOf(claim, week);
    const key = leagueBoardKey(board);
    const timeMs = checked.outcome!.timeMs!;
    const ghostBlob = checked.ghost === null ? null : `ghosts/${row.id}.wsghost`;
    // Before the row that names it: a ghost nobody names is swept away below, a name without one is a broken link.
    if (ghostBlob) await blobs.put(ghostBlob, checked.ghost!);
    const placed = await sql.begin(async (tx) => {
      const [device] = await tx`select 1 from league.devices where id = ${row.device_id} and blocked_at is null for key share`;
      if (!device) return null; // erased or blocked while it was being verified
      const [season] = await tx<{ id: number }[]>`select id from league.seasons where closed_at is null for share`;
      const [admitted] = await tx`select 1 from league.builds where key = ${build.key} and season_id = ${season!.id}`;
      if (!admitted) throw new Superseded(`build ${build.key} is not in the open season`);
      await tx`
        insert into league.boards (season_id, key, kind, river_hash, period)
        values (${season!.id}, ${key}, ${board.kind}, ${board.kind === 'river' ? board.river : null}, ${board.kind === 'river' ? board.week : board.date})
        on conflict (season_id, key) do nothing`;
      const [b] = await tx<{ id: string }[]>`select id from league.boards where season_id = ${season!.id} and key = ${key}`;
      const [before] = await tx<{ id: string; time_ms: number; record_blob: string | null; ghost_blob: string | null }[]>`
        select id, time_ms, record_blob, ghost_blob from league.entries
        where board_id = ${b!.id} and device_id = ${row.device_id} for update`;
      if (before && before.time_ms <= timeMs) return { entryId: before.id, best: false, stale: [row.record_blob, ghostBlob] };
      const [entry] = await tx<{ id: string }[]>`
        insert into league.entries (board_id, device_id, submission_id, time_ms, splits, digest, record_blob, ghost_blob, build_key, quality)
        values (${b!.id}, ${row.device_id}, ${row.id}, ${timeMs}, ${tx.json(checked.outcome!.splits as never)}, ${row.digest},
                ${row.record_blob}, ${ghostBlob}, ${build.key}, ${row.quality})
        on conflict (board_id, device_id) do update set
          submission_id = excluded.submission_id, time_ms = excluded.time_ms, splits = excluded.splits, digest = excluded.digest,
          record_blob = excluded.record_blob, ghost_blob = excluded.ghost_blob, build_key = excluded.build_key,
          quality = excluded.quality, created_at = now()
        returning id`;
      return { entryId: entry!.id, best: true, stale: before ? [before.record_blob, before.ghost_blob] : [] };
    });
    if (!placed) {
      if (ghostBlob) await blobs.remove([ghostBlob]);
      return { state: 'unranked', reason: 'no_board' };
    }
    await blobs.remove(placed.stale.filter((p): p is string => p !== null));
    return { state: 'ranked', entryId: placed.entryId, timeMs, best: placed.best };
  }

  private async settle(row: SubmissionRow, settled: Settled, checked: Checked, build: VerifierBuild | null, cpuMs: number): Promise<void> {
    const { sql, blobs } = this.deps;
    const kept = settled.state === 'ranked' && settled.best;
    const verified =
      checked.outcome && settled.state !== 'rejected'
        ? {
            steps: checked.outcome.steps,
            timeMs: checked.outcome.timeMs,
            finalChecksum: checked.outcome.finalChecksum,
            build: build?.key ?? '',
          }
        : null;
    await sql`
      update league.submissions set
        state = ${settled.state}, leased_until = null, cpu_ms = cpu_ms + ${Math.round(cpuMs)}, build_key = ${build?.key ?? null},
        reason = ${'reason' in settled ? settled.reason : null},
        detail = ${settled.state === 'rejected' ? checked.reasons.join('\n').slice(0, DETAIL_CHARS) : null},
        verified = ${verified ? sql.json(verified) : null},
        entry_id = ${settled.state === 'ranked' ? settled.entryId : null},
        time_ms = ${settled.state === 'ranked' ? settled.timeMs : null},
        best = ${settled.state === 'ranked' ? settled.best : null},
        record_blob = ${kept ? row.record_blob : null}
      where id = ${row.id}`;
    // A record that is not a board's evidence is a player's every input kept for nothing.
    if (!kept) await blobs.remove([row.record_blob]);
  }
}
