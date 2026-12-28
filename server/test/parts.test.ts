/** The parts that need no database: settings, limits, the builds on disk, blob storage, the pool. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FileBlobStore, SupabaseBlobStore } from '../src/blobs/blobStore.ts';
import { BuildRegistry, installShippedBuilds } from '../src/builds/registry.ts';
import { readConfig } from '../src/config.ts';
import { playedAt, runDigest } from '../src/http/intake.ts';
import { WindowLimiter } from '../src/http/limits.ts';
import { VerificationTimeout, VerifierPool } from '../src/verify/pool.ts';
import { stubSubmission } from './support.ts';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'league-parts-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('settings', () => {
  const base = { DATABASE_URL: 'postgres://u:p@db.example.com:5432/x' };

  it('checks the database certificate anywhere but on this machine', () => {
    expect(readConfig(base).databaseSsl).toEqual({ mode: 'verify-full' });
    expect(readConfig({ DATABASE_URL: 'postgres://u@localhost/x' }).databaseSsl).toEqual({ mode: 'off' });
    expect(() => readConfig({ ...base, LEAGUE_DB_SSL: 'require' })).toThrow(/verify-full/);
  });

  it('refuses a setting it cannot mean', () => {
    expect(() => readConfig({})).toThrow(/DATABASE_URL/);
    expect(() => readConfig({ ...base, LEAGUE_ORIGINS: '*' })).toThrow(/not an origin/);
    expect(() => readConfig({ ...base, LEAGUE_ORIGINS: 'https://a.example/play' })).toThrow(/not an origin/);
    expect(() => readConfig({ ...base, PORT: 'http' })).toThrow(/PORT/);
    expect(() => readConfig({ ...base, LEAGUE_BLOBS: 'supabase' })).toThrow(/SUPABASE_URL/);
  });
});

describe('WindowLimiter', () => {
  it('lets a caller through up to the limit, then says how long to wait', () => {
    let now = 0;
    const limiter = new WindowLimiter(2, 60_000, () => now);
    expect([limiter.hit('192.0.2.1'), limiter.hit('192.0.2.1')]).toEqual([0, 0]);
    now = 20_000;
    expect(limiter.hit('192.0.2.1')).toBe(40);
    expect(limiter.hit('192.0.2.2')).toBe(0);
    now = 60_000;
    expect(limiter.hit('192.0.2.1')).toBe(0);
  });

  it('counts an IPv6 /64 as one caller', () => {
    const limiter = new WindowLimiter(1, 60_000, () => 0);
    expect(limiter.hit('2001:db8:1:2::1')).toBe(0);
    expect(limiter.hit('2001:db8:1:2:ffff:1:2:3')).toBeGreaterThan(0);
    expect(limiter.hit('2001:db8:1:3::1')).toBe(0);
    expect(limiter.hit('::ffff:192.0.2.1')).toBe(0);
    expect(limiter.hit('::ffff:192.0.2.2')).toBe(0);
  });
});

describe('when a run was played', () => {
  const times = (startedAt: number, finishedAt: number, sentAt: number) => ({ startedAt, finishedAt, sentAt });

  it('reads the times as ages, so a wrong clock does not matter', () => {
    expect(playedAt(times(1000, 101_000, 151_000), 6000, 9_000_000)).toEqual({ startedAt: 8_850_000, finishedAt: 8_950_000 });
  });

  it('refuses a run shorter than its steps, from the future, or two weeks old', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return (error as { code: string }).code;
      }
      return null;
    };
    expect(code(() => playedAt(times(0, 50_000, 50_000), 6000, 1e9))).toBe('impossible_duration');
    expect(code(() => playedAt(times(0, 100_000, 99_000), 6000, 1e9))).toBe('impossible_time');
    expect(code(() => playedAt(times(0, 100_000, 15 * 86_400_000), 6000, 1e10))).toBe('too_old');
    // A paused run took longer than it lasts.
    expect(code(() => playedAt(times(0, 900_000, 900_000), 6000, 1e9))).toBeNull();
  });
});

describe('runDigest', () => {
  it('is the setup and the inputs: not the claim, the stamps or the times', () => {
    const a = stubSubmission('abc');
    const b = structuredClone(a);
    b.run.recordedAt += 5;
    b.run.build.identity = 'other';
    b.run.claim.timeMs = 1;
    expect(runDigest(b)).toEqual(runDigest(a));
    b.run.setup.launchHour = 8;
    expect(runDigest(b)).not.toEqual(runDigest(a));
    expect(runDigest(stubSubmission('abd'))).not.toEqual(runDigest(a));
  });
});

describe('the builds directory', () => {
  const put = (root: string, key: string, builtAt: string, sim = 'aaaaaaaa') => {
    mkdirSync(join(root, key), { recursive: true });
    writeFileSync(join(root, key, 'verifier.mjs'), '');
    writeFileSync(join(root, key, 'manifest.json'), JSON.stringify({ key, abi: 20, wasm: 'w', sim, commit: 'c', builtAt }));
  };
  const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
  const GRACE = 14 * 86_400_000;

  it('keeps an old build for the grace window after the one that replaced it', () => {
    const root = join(dir, 'builds');
    put(root, 'aaa', at(1));
    put(root, 'bbb', at(2)); // replaced aaa on the 2nd
    put(root, 'ccc', at(30)); // replaced bbb on the 30th
    const loaded = (day: number) => BuildRegistry.load(root, GRACE, Date.parse(at(day))).builds.map((b) => b.key);
    expect(loaded(31)).toEqual(['ccc', 'bbb']);
    expect(loaded(44)).toEqual(['ccc']);
    expect(loaded(300)).toEqual(['ccc']);
  });

  it('names the builds of a stamp, newest first', () => {
    const root = join(dir, 'builds');
    put(root, 'ddd', at(31), 'bbbbbbbb');
    const registry = BuildRegistry.load(root, GRACE, Date.parse(at(32)));
    expect(registry.candidates({ abi: 20, wasm: 'w', sim: 'aaaaaaaa' }).map((b) => b.key)).toEqual(['ccc', 'bbb']);
    expect(registry.candidates({ abi: 21, wasm: 'w', sim: 'aaaaaaaa' })).toEqual([]);
  });

  it('installs what a deploy shipped beside what is there, once', () => {
    const shipped = join(dir, 'shipped');
    const root = join(dir, 'volume');
    put(shipped, 'eee', at(5));
    put(root, 'aaa', at(1));
    expect(installShippedBuilds(shipped, root)).toEqual(['eee']);
    expect(installShippedBuilds(shipped, root)).toEqual([]);
    expect(readdirSync(root).sort()).toEqual(['aaa', 'eee']);
  });

  it('stops at a manifest that is not its directory’s', () => {
    const root = join(dir, 'bad');
    put(root, 'aaa', at(1));
    writeFileSync(join(root, 'aaa', 'manifest.json'), JSON.stringify({ key: 'zzz' }));
    expect(() => BuildRegistry.load(root, GRACE, 0)).toThrow(/not a verifier manifest/);
  });
});

describe('blob storage', () => {
  it('keeps, reads and removes files, and only under its own names', async () => {
    const blobs = new FileBlobStore(join(dir, 'blobs'));
    await blobs.put('runs/a-1.wsrun', '{"é":1}');
    expect(await blobs.get('runs/a-1.wsrun')).toBe('{"é":1}');
    expect(readdirSync(join(dir, 'blobs/runs'))).toEqual(['a-1.wsrun']);
    await blobs.remove(['runs/a-1.wsrun', 'runs/gone.wsrun']);
    expect(await blobs.get('runs/a-1.wsrun')).toBeNull();
    await expect(blobs.get('../../etc/passwd')).rejects.toThrow(/not a blob path/);
    await expect(blobs.put('runs/../x.wsrun', '')).rejects.toThrow(/not a blob path/);
  });

  it('speaks Supabase Storage', async () => {
    const calls: Array<[string, string]> = [];
    let next = new Response('{}');
    const store = new SupabaseBlobStore({ url: 'https://x.supabase.co', key: 'secret', bucket: 'league' }, async (url, init) => {
      calls.push([init?.method ?? 'GET', String(url)]);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret');
      return next;
    });
    await store.put('runs/a.wsrun', 'x');
    next = new Response('hello');
    expect(await store.get('runs/a.wsrun')).toBe('hello');
    next = new Response('{"statusCode":"404","error":"not_found"}', { status: 400 });
    expect(await store.get('runs/a.wsrun')).toBeNull();
    next = new Response('denied', { status: 403 });
    await expect(store.get('runs/a.wsrun')).rejects.toThrow(/HTTP 403/);
    next = new Response('[]');
    await store.remove(['runs/a.wsrun']);
    expect(calls).toEqual([
      ['POST', 'https://x.supabase.co/storage/v1/object/league/runs/a.wsrun'],
      ['GET', 'https://x.supabase.co/storage/v1/object/authenticated/league/runs/a.wsrun'],
      ['GET', 'https://x.supabase.co/storage/v1/object/authenticated/league/runs/a.wsrun'],
      ['GET', 'https://x.supabase.co/storage/v1/object/authenticated/league/runs/a.wsrun'],
      ['DELETE', 'https://x.supabase.co/storage/v1/object/league'],
    ]);
  });
});

describe('VerifierPool', () => {
  const bundle = (name: string, body: string): URL => {
    const file = join(dir, `${name}.mjs`);
    writeFileSync(file, `import { parentPort, workerData } from 'node:worker_threads';\n${body}`);
    return pathToFileURL(file);
  };
  const JOB = { kind: 'describe' } as const;

  it('stops a job past its CPU allowance, whatever it says', async () => {
    const pool = new VerifierPool({ size: 1, floorMs: 200, pollMs: 20 });
    const spin = bundle('spin', 'for (;;) {}');
    await expect(pool.run(spin, JOB)).rejects.toBeInstanceOf(VerificationTimeout);
    // And the slot is free again.
    const ok = bundle('ok', "parentPort.postMessage({ type: 'result', result: { kind: 'describe', build: 1 } });");
    expect((await pool.run(ok, JOB)).result).toEqual({ kind: 'describe', build: 1 });
    await pool.close();
  });

  it('reports a crash, an exit without an answer and an error', async () => {
    const pool = new VerifierPool({ size: 3 });
    await expect(pool.run(bundle('crash', "throw new Error('boom')"), JOB)).rejects.toThrow('boom');
    await expect(pool.run(bundle('silent', ''), JOB)).rejects.toThrow(/without an answer/);
    await expect(pool.run(bundle('says', "parentPort.postMessage({ type: 'error', message: 'no' })"), JOB)).rejects.toThrow('no');
    await pool.close();
    await expect(pool.run(bundle('late', ''), JOB)).rejects.toThrow(/closed/);
  });

  it('takes the answer of a thread that is gone the moment it has given it', async () => {
    // A race between two threads: one try in twenty or so lost it, so many tries at once.
    const tries = 200;
    const pool = new VerifierPool({ size: 16 });
    const quick = bundle('quick', "parentPort.postMessage({ type: 'result', result: { kind: 'describe' } });");
    const found = await Promise.all(Array.from({ length: tries }, () => pool.run(quick, JOB)));
    expect(found.map((o) => o.result)).toEqual(Array(tries).fill({ kind: 'describe' }));
    await pool.close();
  });

  it('gives a worker none of the service’s environment', async () => {
    vi.stubEnv('LEAGUE_SECRET_FOR_TEST', 'x');
    const pool = new VerifierPool({ size: 1 });
    const env = bundle('env', "parentPort.postMessage({ type: 'result', result: Object.keys(process.env) });");
    expect((await pool.run(env, JOB)).result).toEqual([]);
    await pool.close();
    vi.unstubAllEnvs();
  });
});
