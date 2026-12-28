/**
 * submitQueue.ts — the runs on their way to the league (#660 C).
 *
 * A finished league run is put here first and sent from here, so a run played with no network is
 * kept (IndexedDB, through the page's one store) and goes when there is one: at the finish, on
 * the browser's `online`, on the next visit, and through the service worker's background sync
 * where the browser has it (platform/swLeague.ts). Sending twice is harmless: the service answers
 * a run it already has with the same receipt.
 *
 * What the service said last is kept with each run, so the results screen and the boards can say
 * where it stands; the record itself is dropped as soon as the service has it.
 */
import { wallClockEpochMs } from '../../utils/wallClock';
import { storeGet, storeRemove, storeSet } from '../persistence/store';
import {
  LEAGUE_ENVELOPE_VERSION,
  type LeagueSubmissionReply,
  type LeagueSubmissionStatus,
} from '../runRecord/leagueContract';
import { leagueCall } from './leagueApi';
import { getLeagueDevice } from './leagueDevice';

const KEY = 'watershed.league.queue';
/** Runs kept, sent or not. The oldest goes when another finishes: the queue is not an archive. */
export const LEAGUE_QUEUE_MAX = 5;

export interface LeagueRunToSend {
  /** The `.wsrun` text. */
  run: string;
  /** The level JSON of the player river it was run on, or null. */
  river: string | null;
  timeMs: number;
  startedAt: number;
  finishedAt: number;
}

export interface QueuedLeagueRun {
  id: string;
  timeMs: number;
  startedAt: number;
  finishedAt: number;
  /** The two payloads, until the service has the run (or will never take it). */
  run?: string;
  river?: string | null;
  /** The service's id for it, once sent. */
  submission?: string;
  status?: LeagueSubmissionStatus;
  /** Why the service would not take it (its error code). */
  refused?: string;
  /** Not before this instant (the service said when to come back). */
  notBefore?: number;
}

/** The service cannot take the run now, but may later: it stays in the queue. */
const TRY_LATER = new Set(['offline', 'internal', 'too_many_requests', 'too_many_submissions', 'too_many_waiting', 'allowance_spent', 'unknown_build', 'busy']);

const EMPTY: readonly QueuedLeagueRun[] = [];
// run-state: session — the page's subscribers; the queue itself is in the store
const listeners = new Set<() => void>();
// run-state: cache — the stored text and what it parsed to, so a read is a stable snapshot
let parsed: { text: string | null; runs: readonly QueuedLeagueRun[] } = { text: null, runs: EMPTY };
// run-state: session — the flush in flight, shared by whoever asks for one
let flushing: Promise<void> | null = null;

/** The queue, oldest first. The same array until it changes. */
export function getLeagueRuns(): readonly QueuedLeagueRun[] {
  const text = storeGet(KEY);
  if (text === parsed.text) return parsed.runs;
  let runs: readonly QueuedLeagueRun[] = EMPTY;
  try {
    const raw = JSON.parse(text ?? 'null') as { v?: unknown; runs?: unknown } | null;
    if (raw?.v === 1 && Array.isArray(raw.runs)) runs = raw.runs as QueuedLeagueRun[];
  } catch {
    // A torn write: nothing to send.
  }
  parsed = { text, runs };
  return runs;
}

export function subscribeLeagueRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function write(runs: readonly QueuedLeagueRun[]): void {
  if (runs.length === 0) storeRemove(KEY);
  else storeSet(KEY, JSON.stringify({ v: 1, runs }));
  for (const listener of [...listeners]) listener();
}

/** Change one run, if it is still in the queue (it may have been cleared while a request was out). */
function update(id: string, change: (run: QueuedLeagueRun) => QueuedLeagueRun): void {
  const runs = getLeagueRuns();
  if (runs.some((run) => run.id === id)) write(runs.map((run) => (run.id === id ? change(run) : run)));
}

/** Nothing more will come of it: on a board, off every board, or refused. */
export function isLeagueRunSettled(run: QueuedLeagueRun): boolean {
  return run.refused !== undefined || (run.status !== undefined && run.status.state !== 'queued');
}

/** Queue a finished run and start sending. Returns its queue id; null when this device is not in the league. */
export function queueLeagueRun(run: LeagueRunToSend): string | null {
  if (!getLeagueDevice()) return null;
  const id = crypto.randomUUID();
  write([...getLeagueRuns(), { id, ...run }].slice(-LEAGUE_QUEUE_MAX));
  void flushLeagueRuns();
  return id;
}

/** Forget every run, sent or not (the player left the league). */
export function clearLeagueRuns(): void {
  write(EMPTY);
}

/** The request body for a queued run; the record goes in as the text it is, never re-serialised. */
export function submissionBody(run: QueuedLeagueRun, sentAt: number): string {
  const { startedAt, finishedAt } = run;
  const rest = JSON.stringify({ envelope: LEAGUE_ENVELOPE_VERSION, startedAt, finishedAt, sentAt });
  return `${rest.slice(0, -1)},"run":${run.run},"river":${run.river ?? 'null'}}`;
}

const noPayload = ({ run: _run, river: _river, notBefore: _notBefore, ...rest }: QueuedLeagueRun): QueuedLeagueRun => rest;

/** Send one run. False when there is no point in trying the next one now. */
async function send(run: QueuedLeagueRun, key: string): Promise<boolean> {
  const reply = await leagueCall<LeagueSubmissionReply>('POST', '/v1/submissions', { key, body: submissionBody(run, wallClockEpochMs()) });
  if (reply.ok) {
    update(run.id, (it) => ({ ...noPayload(it), submission: reply.value.id, status: reply.value.status }));
    return true;
  }
  const { error, retryAfterSec } = reply;
  if (!TRY_LATER.has(error)) {
    update(run.id, (it) => ({ ...noPayload(it), refused: error }));
    return true;
  }
  if (retryAfterSec !== undefined) update(run.id, (it) => ({ ...it, notBefore: wallClockEpochMs() + retryAfterSec * 1000 }));
  return false;
}

/** Ask how a sent run is doing. */
async function check(run: QueuedLeagueRun, key: string): Promise<void> {
  const reply = await leagueCall<LeagueSubmissionReply>('GET', `/v1/submissions/${run.submission}`, { key });
  if (reply.ok) update(run.id, (it) => ({ ...it, status: reply.value.status }));
  // The service has forgotten it (past its retention): nothing more to learn.
  else if (reply.error === 'not_found') update(run.id, (it) => ({ ...it, status: { state: 'failed' } }));
}

async function flush(): Promise<void> {
  const device = getLeagueDevice();
  if (!device) return;
  let sending = true;
  for (const run of getLeagueRuns()) {
    if (isLeagueRunSettled(run)) continue;
    // Left, or joined afresh, while a request was out.
    if (getLeagueDevice()?.key !== device.key) return;
    if (run.submission !== undefined) await check(run, device.key);
    else if (sending && run.run !== undefined && (run.notBefore ?? 0) <= wallClockEpochMs()) sending = await send(run, device.key);
  }
}

/** Send what is waiting and refresh what was sent. Calls while one is running share it. */
export function flushLeagueRuns(): Promise<void> {
  flushing ??= flush().finally(() => {
    flushing = null;
  });
  return flushing;
}
