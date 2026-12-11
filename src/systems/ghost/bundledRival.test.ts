import { beforeEach, describe, expect, it } from 'vitest';
import { deflateSync, strToU8 } from 'fflate';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, strFromU8 } from 'fflate';
import {
  BUNDLED_RIVAL_HOUR,
  bundledRivalUrl,
  ensureBundledRival,
  getBundledRival,
  isUsableBundledRival,
  resetBundledRivalsForTests,
} from './bundledRival';
import { importGhostFromJson } from './ghostExport';
import { judgeGhostFairness, fairnessFromGhostFile, buildGhostHydroFairness } from './hydroFairness';

const ghost = (over: Record<string, unknown> = {}) => ({
  codecVersion: 5, mapId: 'meander', timeMs: 90_000, ghostData: 'AAAA', exportedAt: 1, launchHour: 6, vehicle: 'runner', ...over,
});
const respond = (body: unknown, ok = true) =>
  (async () => ({ ok, arrayBuffer: async () => { const u = body as Uint8Array; return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); } })) as unknown as typeof fetch;

describe('bundled racer rival', () => {
  beforeEach(resetBundledRivalsForTests);

  it('loads a deflated ghost once and keeps it', async () => {
    const z = deflateSync(strToU8(JSON.stringify(ghost())));
    let calls = 0;
    const f = ((...a: unknown[]) => { calls += 1; return (respond(z) as (...x: unknown[]) => unknown)(...a); }) as unknown as typeof fetch;
    await ensureBundledRival('meander', 'runner', f, '/');
    await ensureBundledRival('meander', 'runner', f, '/');
    expect(calls).toBe(1);
    expect(getBundledRival('meander', 'runner')?.timeMs).toBe(90_000);
    expect(bundledRivalUrl('meander', 'runner', '/x/')).toBe('/x/rivals/meander-runner.wsghost.z');
  });

  it('refuses assisted, wrong-map and wrong-hour files', async () => {
    for (const bad of [{ assists: 2 }, { mapId: 'delta' }, { launchHour: 9 }]) {
      resetBundledRivalsForTests();
      await ensureBundledRival('meander', 'runner', respond(deflateSync(strToU8(JSON.stringify(ghost(bad))))), '/');
      expect(getBundledRival('meander', 'runner')).toBeNull();
    }
  });

  it('is absent, not an error, when the file is missing or corrupt', async () => {
    await ensureBundledRival('meander', 'raft', respond(new Uint8Array(), false), '/');
    expect(getBundledRival('meander', 'raft')).toBeNull();
    await ensureBundledRival('meander', 'runner', respond(new Uint8Array([1, 2, 3])), '/');
    expect(getBundledRival('meander', 'runner')).toBeNull();
  });

  it('every committed rival is a clean, fair-keyed racer ghost', () => {
    const dir = join(process.cwd(), 'public/rivals');
    const files = readdirSync(dir).filter((f) => f.endsWith('.wsghost.z'));
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) {
      const [, map, vehicle] = /^(.+)-(runner|raft)\.wsghost\.z$/.exec(f)!;
      const r = importGhostFromJson(strFromU8(inflateSync(new Uint8Array(readFileSync(join(dir, f))))), map);
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(isUsableBundledRival(r.file, map)).toBe(true);
      expect(r.file.vehicle).toBe(vehicle);
      expect(r.file.launchHour).toBe(BUNDLED_RIVAL_HOUR);
    }
  });

  it('is withheld at another launch hour and when the run is assisted', () => {
    const f = ghost() as never;
    const live = (launchHour: number, assists: number) =>
      buildGhostHydroFairness({ launchHour, events: [], qualityPreset: 'high', conditionsKey: '', assists } as never);
    void live;
    expect(judgeGhostFairness(live(6, 0), fairnessFromGhostFile(f), 'rival').kind).not.toBe('refused');
    expect(judgeGhostFairness(live(14, 0), fairnessFromGhostFile(f), 'rival').kind).toBe('refused');
    expect(judgeGhostFairness(live(6, 2), fairnessFromGhostFile(f), 'rival').kind).toBe('refused');
  });
});
