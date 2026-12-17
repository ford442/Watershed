import { describe, expect, it } from 'vitest';
import { createInputFrame } from '../../input/InputFrame';
import { appendRunStep, createRunStepLog } from './runStepLog';
import { buildWsRunFile, compareRunOutcomes, exportWsRunToJson, parseWsRun, stepsToMs, type RunOutcome, type WsRunFile } from './wsrunFile';

const outcome = (over: Partial<RunOutcome> = {}): RunOutcome => ({
  steps: 120,
  finishStep: 100,
  timeMs: stepsToMs(100, 1000 / 60),
  splits: [
    { segmentIndex: 0, tMs: 400, speed: 12.5 },
    { segmentIndex: 1, tMs: 1200, speed: 14.25 },
  ],
  checksums: ['aaaa0000', 'bbbb1111'],
  finalChecksum: 'cccc2222',
  pose: [0.5, -6.25, -120.125],
  wipeout: false,
  ...over,
});

function sampleFile(over: Partial<WsRunFile> = {}): WsRunFile {
  const steps = createRunStepLog();
  const f = Object.assign(createInputFrame(), { moveY: 1 });
  for (let i = 0; i < 120; i += 1) appendRunStep(steps, f, { x: 0, y: 0, z: 0, w: 1 });
  const file = buildWsRunFile({
    build: { identity: 'abc1234 test', abi: 19, wasm: 'b7b45413b7ade277', sim: 'dad30f83' },
    setup: {
      mapId: 'meander',
      mapRevision: '5f274979',
      vehicle: 'runner',
      launchHour: 6,
      seed: 12345,
      quality: 'medium',
      conditions: { weatherScript: [{ atReachFraction: 0, weather: 'clear', intensity: 0, rampSeconds: 0 }], temperature: 8, snowpackIndex: 0.65 },
      assists: 0,
      journeyMode: 'single',
      loadoutId: 'balanced',
      placedCacheIds: [],
      river: null,
    },
    clock: { stepMs: 1000 / 60, commitEvery: 60 },
    respawns: [40],
    steps,
    claim: outcome(),
    recordedAt: 1_765_000_000_000,
  });
  return { ...file, ...over };
}

describe('.wsrun file (#642 A.1)', () => {
  it('round-trips through JSON with its step log', () => {
    const text = exportWsRunToJson(sampleFile());
    const parsed = parseWsRun(text);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.file).toEqual(sampleFile());
    expect(parsed.steps.frames).toBe(120);
    expect(parsed.steps.rows).toBe(1);
  });

  it('names what is wrong with a file it cannot read', () => {
    const reason = (text: string) => {
      const r = parseWsRun(text);
      return r.ok ? 'ok' : r.reason;
    };
    const file = sampleFile();
    expect(reason('{')).toBe('invalid_json');
    expect(reason(JSON.stringify({ ...file, format: 'wsghost' }))).toBe('invalid_format');
    expect(reason(JSON.stringify({ ...file, version: 2 }))).toBe('version_mismatch');
    expect(reason(JSON.stringify({ ...file, setup: { ...file.setup, launchHour: 24 } }))).toBe('invalid_format');
    expect(reason(JSON.stringify({ ...file, setup: { ...file.setup, quality: 'potato' } }))).toBe('invalid_format');
    expect(reason(JSON.stringify({ ...file, clock: { ...file.clock, commitEvery: 0 } }))).toBe('invalid_format');
    expect(reason(JSON.stringify({ ...file, claim: { ...file.claim, pose: [1, 2] } }))).toBe('invalid_format');
    expect(reason(JSON.stringify({ ...file, inputs: 'AAAA' }))).toBe('damaged_inputs');
  });

  it('holds the claim to its inputs: step count, respawn order and range', () => {
    const message = (f: WsRunFile) => {
      const r = parseWsRun(exportWsRunToJson(f));
      return r.ok ? 'ok' : r.message;
    };
    const file = sampleFile();
    expect(message({ ...file, claim: outcome({ steps: 121 }) })).toMatch(/121 steps; the inputs hold 120/);
    expect(message({ ...file, respawns: [60, 30] })).toMatch(/out of order/);
    expect(message({ ...file, respawns: [121] })).toMatch(/past the last step/);
    // A respawn after the very last step is a real respawn (the wipeout screen, then the export).
    expect(message({ ...file, respawns: [120] })).toBe('ok');
  });
});

describe('compareRunOutcomes', () => {
  it('agrees with itself, and with itself through JSON', () => {
    const a = outcome({ pose: [-0, 1, 2] });
    expect(compareRunOutcomes(a, a)).toEqual([]);
    // JSON writes -0 as 0: a claim read back from a file still matches the run that wrote it.
    expect(compareRunOutcomes(JSON.parse(JSON.stringify(a)) as RunOutcome, a)).toEqual([]);
  });

  it('is exact: one ulp of pose, one split checksum, one extra split', () => {
    const a = outcome();
    const ulp = outcome({ pose: [0.5, -6.25, -120.125 + 2 ** -46] });
    expect(compareRunOutcomes(a, ulp)).toEqual([expect.stringMatching(/^pose: /)]);
    const swe = outcome({ checksums: ['aaaa0000', 'bbbb1112'] });
    expect(compareRunOutcomes(a, swe)).toEqual([expect.stringMatching(/^split 1: .*bbbb1111.*bbbb1112/)]);
    const more = outcome({ splits: [...a.splits, { segmentIndex: 2, tMs: 2000, speed: 15 }], checksums: [...a.checksums, 'dddd3333'] });
    expect(compareRunOutcomes(a, more)).toEqual([expect.stringMatching(/^split 2: claimed none, verified segment 2/)]);
    const late = outcome({ finishStep: 101, timeMs: stepsToMs(101, 1000 / 60) });
    expect(compareRunOutcomes(a, late)).toEqual([expect.stringMatching(/^finishStep/), expect.stringMatching(/^timeMs/)]);
  });
});
