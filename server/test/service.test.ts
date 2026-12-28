/**
 * The whole service with its real verifier (#660 B, D.1): runs recorded here, submitted over HTTP,
 * re-simulated by this checkout's bundle in worker threads.
 *
 *   - the campaign's committed record verifies to its own steps and SWE checksum;
 *   - so does every `.wsrun` in LEAGUE_BROWSER_RUNS (what the browser smokes recorded, in CI);
 *   - each with one step changed is rejected;
 *   - a pilot's daily finish is ranked, with a ghost made from the re-simulation;
 *   - a run on a player river is ranked once the novice has finished that river.
 *
 * `pnpm test:league` builds the bundle first. The CPU per minute of run is printed, and written
 * to LEAGUE_TIMINGS when set (docs/reference/LEAGUE_SERVICE.md quotes it).
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordPilotFinish, tamperStep } from '../../src/sim/headless/verify/pilotRecord';
import { dailyRiverFor } from '../../src/systems/daily/dailyRiver';
import { importGhostFromJson } from '../../src/systems/ghost/ghostExport';
import { createUserRiver } from '../../src/systems/map/userRiverSession';
import { isoWeekKey, LEAGUE_ENVELOPE_VERSION, LEAGUE_RIVER_BACKING_MAP, type LeagueBoardReply, type LeagueSubmissionReply } from '../../src/systems/runRecord/leagueContract';
import { RunStepField } from '../../src/systems/runRecord/runStepLog';
import { exportWsRunToJson, type WsRunFile } from '../../src/systems/runRecord/wsrunFile';
import { NO_ASSISTS } from '../../src/systems/settings/access';
import { runDigest } from '../src/http/intake.ts';
import { startService, type Service } from '../src/service.ts';
import { createDatabase, DAY, NOW, Player, testConfig, type TestDatabase } from './support.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const LUMBER = join(repo, 'verification/fixtures/runs/lumber_trestle.wsrun');
const browserRuns = process.env['LEAGUE_BROWSER_RUNS'];

let database: TestDatabase;
let service: Service;
let dir: string;
let when = NOW;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'league-service-'));
  database = await createDatabase();
  const config = testConfig(database.url, { blobs: join(dir, 'blobs'), builds: join(repo, 'server/builds') });
  service = await startService(
    { ...config, limits: { ...config.limits, queuedPerDevice: 20, devicesPerHour: 100, requestsPerMinute: 100_000 } },
    { now: () => NOW },
  );
  await service.ready;
});
afterAll(async () => {
  await service?.close();
  await database?.drop();
  rmSync(dir, { recursive: true, force: true });
});

const parse = (text: string): WsRunFile => JSON.parse(text) as WsRunFile;

/** Send a record as a page would; runs of one device are laid end to end, back in time. */
async function send(player: Player, text: string, river: Record<string, unknown> | null = null): Promise<string> {
  const run = parse(text);
  const lasted = Math.ceil((run.claim.steps * 1000) / 60) + 500;
  const finishedAt = when;
  when -= lasted + 1000;
  const reply = await player.submit({ envelope: LEAGUE_ENVELOPE_VERSION, run, river, startedAt: finishedAt - lasted, finishedAt, sentAt: NOW });
  expect(reply.body.error, JSON.stringify(reply.body)).toBeUndefined();
  return reply.body.id as string;
}

async function verdict(player: Player, id: string): Promise<LeagueSubmissionReply> {
  for (;;) {
    const { body } = await player.call('GET', `/v1/submissions/${id}`);
    if (body.status.state !== 'queued') return body as LeagueSubmissionReply;
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** One 60th of a second steered the other way, a third of the way in. */
const oneStepChanged = (text: string): string =>
  tamperStep(text, Math.floor(parse(text).claim.steps / 3), (row) => {
    row[RunStepField.MOVE_X] = row[RunStepField.MOVE_X]! > 0 ? -1 : 1;
  });

const records = (): Array<[string, string]> => {
  const list: Array<[string, string]> = [['lumber_trestle.wsrun (committed)', readFileSync(LUMBER, 'utf8')]];
  if (browserRuns) {
    const names = readdirSync(browserRuns).filter((n) => n.endsWith('.wsrun'));
    if (names.length === 0) throw new Error(`no .wsrun in LEAGUE_BROWSER_RUNS (${browserRuns})`);
    // A smoke plays its script twice, to the same inputs: one run to the service. It has to have come out the same.
    const seen = new Map<string, WsRunFile['claim']>();
    for (const name of names.sort()) {
      const text = readFileSync(join(browserRuns, name), 'utf8');
      const run = parse(text);
      const digest = runDigest({ run }).toString('hex');
      const before = seen.get(digest);
      if (before) expect(run.claim, `${name}: the same inputs, another claim`).toEqual(before);
      else list.push([`${name} (browser)`, text]);
      seen.set(digest, run.claim);
    }
  }
  return list;
};

describe('recorded runs', () => {
  it.concurrent.each(records())('%s verifies to its finish and SWE checksum; with one step changed it does not', async (_name, text) => {
    const player = await Player.join(service.app, 'Recorder');
    const { claim } = parse(text);
    const [honest, changed] = [await send(player, text), await send(player, oneStepChanged(text))];
    const good = await verdict(player, honest);
    expect(good.status.state).toBe('unranked'); // no board for an authored map outside the daily
    expect(good.verified).toMatchObject({ steps: claim.steps, timeMs: claim.timeMs, finalChecksum: claim.finalChecksum });
    expect(await verdict(player, changed)).toMatchObject({ status: { state: 'rejected', reason: 'mismatch' }, verified: null });
  });
});

describe('the daily river', () => {
  it('ranks a finish, apart from an assisted one, and gives its ghost', async () => {
    const { mapId, launchHour, conditions } = dailyRiverFor(DAY);
    const options = { mapId, launchHour, conditions } as const;
    const text = await recordPilotFinish(options);
    const assisted = await recordPilotFinish({ ...options, assists: { ...NO_ASSISTS, guideRibbon: true } });
    const player = await Player.join(service.app, 'Racer');
    const ids = [await send(player, text), await send(player, assisted), await send(player, exportWsRunToJson({ ...parse(text), claim: { ...parse(text).claim, timeMs: 60_000, finishStep: 3600 } }))];
    const [plain, helped, faked] = await Promise.all(ids.map((id) => verdict(player, id)));
    // The last is the first's own inputs with a better claim: the same submission, already here.
    expect(faked!.id).toBe(plain!.id);
    const { timeMs } = parse(text).claim;
    const board = `daily_${DAY}_runner_a0_h${String(launchHour).padStart(2, '0')}`;
    expect(plain!.status).toEqual({ state: 'ranked', board, season: 1, rank: 1, timeMs, best: true });
    expect(helped!.status).toMatchObject({ state: 'ranked', board: board.replace('_a0_', `_a${parse(assisted).setup.assists.toString(16)}_`) });

    const { entries } = (await player.call('GET', `/v1/boards/${board}`)).body as LeagueBoardReply;
    expect(entries).toMatchObject([{ name: 'Racer', timeMs, ghost: true, mine: true }]);
    const ghost = await service.app.inject({ url: `/v1/entries/${entries[0]!.id}/ghost` });
    expect(importGhostFromJson(ghost.body)).toMatchObject({ ok: true });

    // A forged claim from someone else, on inputs of its own, does not stand.
    const forger = await Player.join(service.app, 'Forger');
    const forged = parse(oneStepChanged(text));
    const id = await send(forger, exportWsRunToJson({ ...forged, claim: { ...forged.claim, timeMs: 60_000, finishStep: 3600 } }));
    expect((await verdict(forger, id)).status).toEqual({ state: 'rejected', reason: 'mismatch' });
  });
});

describe('a player river', () => {
  it('is verified by the novice, ranked in its week, and published', async () => {
    const level = JSON.parse(readFileSync(join(repo, 'src/maps/lumber_flume.json'), 'utf8')) as Record<string, unknown>;
    const river = createUserRiver('test', level as never);
    const text = await recordPilotFinish({ mapId: LEAGUE_RIVER_BACKING_MAP, launchHour: 6, river });
    const player = await Player.join(service.app, 'Builder');
    const found = await verdict(player, await send(player, text, level));
    expect(found.status).toMatchObject({ state: 'ranked', board: `river_${river.hash}_${isoWeekKey(NOW)}_runner_a0_h06` });
    expect((await service.app.inject({ url: `/v1/rivers/${river.hash}` })).json()).toEqual(level);
    // A level is checked against the hash it is sent under.
    const posing = parse(oneStepChanged(text));
    const other = await Player.join(service.app, 'Swapper');
    const id = await send(other, exportWsRunToJson({ ...posing, setup: { ...posing.setup, river: '00000001' } }), level);
    expect((await verdict(other, id)).status).toEqual({ state: 'rejected', reason: 'refused' });
  });
});

describe('what it costs', () => {
  it('stays a fraction of the allowance', async () => {
    const rows = await service.sql<{ per_minute: number; steps: number }[]>`
      select cpu_ms / (steps / 3600.0) as per_minute, steps from league.submissions where state in ('ranked', 'unranked', 'rejected') order by 1`;
    const perMinute = rows.map((r) => Number(r.per_minute));
    const p95 = perMinute[Math.min(perMinute.length - 1, Math.ceil(perMinute.length * 0.95) - 1)]!;
    const summary = { runs: rows.length, medianMs: Math.round(perMinute[perMinute.length >> 1]!), p95Ms: Math.round(p95), arch: process.arch };
    console.log(`verification CPU per minute of run: ${JSON.stringify(summary)}`);
    const out = process.env['LEAGUE_TIMINGS'];
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
    }
    expect(p95).toBeLessThan(5 * 60_000);
  });
});
