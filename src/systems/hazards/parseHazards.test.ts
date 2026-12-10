import { describe, expect, it } from 'vitest';
import { validateLevel } from '../../utils/levelValidator';
import { MAP_REGISTRY } from '../../maps/registry';
import { parseHazards } from './parseHazards';
import {
  HAZARD_DEBRIS_DEFAULTS,
  HAZARD_DEFAULT_ACTIVE_SECONDS,
  HAZARD_DEFAULT_ARM_DISTANCE,
  HAZARD_DEFAULT_RADIUS,
  HAZARD_DEFAULT_TELEGRAPH_SECONDS,
  HAZARD_MAX_DEBRIS,
  HAZARD_MIN_TELEGRAPH_SECONDS,
} from './hazardTypes';

const JAM = {
  id: 'lumber-jam',
  kind: 'logJam',
  segmentIndex: 9,
  hydroEventId: 'dam-pulse',
  trigger: { type: 'stage', above: 0.6, distance: 60 },
  telegraphSeconds: 2.5,
  activeSeconds: 8,
  consequence: { wetness: 0.4, chill: 0.1 },
};

describe('parseHazards (#522 A)', () => {
  it('fills the defaults the lifecycle reads', () => {
    expect(parseHazards([{ id: 'a', kind: 'damRelease', segmentIndex: 3, trigger: { type: 'proximity', distance: 12 } }])).toEqual([
      {
        id: 'a',
        kind: 'damRelease',
        segmentIndex: 3,
        centerT: 0.5,
        lateralOffset: 0,
        radius: HAZARD_DEFAULT_RADIUS,
        armDistance: HAZARD_DEFAULT_ARM_DISTANCE,
        trigger: { type: 'proximity', distance: 12 },
        telegraphSeconds: HAZARD_DEFAULT_TELEGRAPH_SECONDS,
        activeSeconds: HAZARD_DEFAULT_ACTIVE_SECONDS,
      },
    ]);
  });

  it('gives a logJam and an iceBridge their kind\'s debris, and the other kinds none (#610)', () => {
    const at = { segmentIndex: 3, trigger: { type: 'proximity', distance: 12 } };
    const [jam, ice, dam, flood] = parseHazards([
      { id: 'j', kind: 'logJam', ...at },
      { id: 'i', kind: 'iceBridge', ...at },
      { id: 'd', kind: 'damRelease', ...at, debris: { count: 4 } },
      { id: 'f', kind: 'flashFlood', ...at },
    ]);
    expect(jam?.debris).toEqual(HAZARD_DEBRIS_DEFAULTS.logJam);
    expect(ice?.debris).toEqual(HAZARD_DEBRIS_DEFAULTS.iceBridge);
    expect(dam?.debris).toBeUndefined();
    expect(flood?.debris).toBeUndefined();
  });

  it('reads authored debris over the defaults, clamped (#610)', () => {
    const at = { id: 'j', kind: 'logJam', segmentIndex: 3, trigger: { type: 'proximity', distance: 12 } };
    expect(parseHazards([{ ...at, debris: { count: 4, speed: 9, size: 1.5, spread: 3 } }])[0]?.debris).toEqual({
      count: 4,
      speed: 9,
      size: 1.5,
      spread: 3,
    });
    expect(parseHazards([{ ...at, debris: { count: 99, speed: -3, size: 100, spread: 'wide' } }])[0]?.debris).toEqual({
      count: HAZARD_MAX_DEBRIS,
      speed: HAZARD_DEBRIS_DEFAULTS.logJam!.speed,
      size: 6,
      spread: HAZARD_DEBRIS_DEFAULTS.logJam!.spread,
    });
    expect(parseHazards([{ ...at, debris: { count: 0.5 } }])[0]?.debris?.count).toBe(HAZARD_DEBRIS_DEFAULTS.logJam!.count);
  });

  it('keeps an authored hazard as written', () => {
    const [jam] = parseHazards([JAM]);
    expect(jam).toMatchObject({
      id: 'lumber-jam',
      hydroEventId: 'dam-pulse',
      trigger: { type: 'stage', above: 0.6, distance: 60 },
      telegraphSeconds: 2.5,
      activeSeconds: 8,
      consequence: { wetness: 0.4, chill: 0.1 },
    });
  });

  it('drops what it cannot run, and a repeated id', () => {
    const parsed = parseHazards([
      JAM,
      { ...JAM }, // duplicate id
      { ...JAM, id: 'k', kind: 'kraken' },
      { ...JAM, id: 'n', segmentIndex: -1 },
      { ...JAM, id: 'f', segmentIndex: 1.5 },
      { ...JAM, id: 't', trigger: { type: 'whenever' } },
      { ...JAM, id: 'p', trigger: { type: 'proximity', distance: 0 } },
      { ...JAM, id: 'd', trigger: { type: 'delay', seconds: -1 } },
      { ...JAM, id: 'l', trigger: { type: 'load', seconds: 2 } },
      { ...JAM, id: 'm', trigger: { type: 'load', distance: 40 } },
      null,
      'jam',
    ]);
    expect(parsed.map((h) => h.id)).toEqual(['lumber-jam']);
    expect(parseHazards(undefined)).toEqual([]);
    expect(parseHazards({})).toEqual([]);
  });

  it('clamps a too-short telegraph up to the minimum and the consequence into 0–1', () => {
    const [h] = parseHazards([{ ...JAM, telegraphSeconds: 0.5, consequence: { wetness: 3, chill: -1 } }]);
    expect(h.telegraphSeconds).toBe(HAZARD_MIN_TELEGRAPH_SECONDS);
    expect(h.consequence).toEqual({ wetness: 1, chill: 0 });
  });
});

describe('level schema: hazards[] (#522 A)', () => {
  const base = MAP_REGISTRY.lumber.levelData;
  const errorsFor = (hazards: unknown[]) =>
    validateLevel({ ...base, hazards }).errors.filter((e) => e.field.startsWith('hazards'));

  it('accepts each trigger type', () => {
    expect(
      errorsFor([
        JAM,
        { id: 'b', kind: 'iceBridge', segmentIndex: 2, trigger: { type: 'proximity', distance: 10 } },
        { id: 'c', kind: 'damRelease', segmentIndex: 4, trigger: { type: 'delay', seconds: 3 }, hours: [14] },
        {
          id: 'd',
          kind: 'iceBridge',
          segmentIndex: 2,
          trigger: { type: 'load', distance: 120, seconds: 2, meltAbove: 1, meltGain: 1.5 },
        },
      ]),
    ).toEqual([]);
  });

  it('keeps a load trigger with its melt term, clamped, and leaves the term out when unauthored (#610)', () => {
    const [bridge] = parseHazards([
      { ...JAM, kind: 'iceBridge', trigger: { type: 'load', distance: 120, seconds: 2, meltAbove: -1, meltGain: 40 } },
    ]);
    expect(bridge.trigger).toEqual({ type: 'load', distance: 120, seconds: 2, meltAbove: 0, meltGain: 10 });
    const [plain] = parseHazards([{ ...JAM, trigger: { type: 'load', distance: 50, seconds: 1 } }]);
    expect(plain.trigger).toEqual({ type: 'load', distance: 50, seconds: 1 });
  });

  it('rejects a telegraph under 1.5 s, an unknown kind, field or trigger type, and no trigger', () => {
    expect(errorsFor([{ ...JAM, telegraphSeconds: 1 }]).length).toBeGreaterThan(0);
    expect(errorsFor([{ ...JAM, kind: 'kraken' }]).length).toBeGreaterThan(0);
    expect(errorsFor([{ ...JAM, colour: 'red' }]).length).toBeGreaterThan(0);
    expect(errorsFor([{ ...JAM, trigger: { type: 'whenever' } }]).length).toBeGreaterThan(0);
    expect(errorsFor([{ ...JAM, trigger: { type: 'delay', seconds: 1, colour: 'red' } }]).length).toBeGreaterThan(0);
    expect(errorsFor([{ ...JAM, trigger: undefined }]).length).toBeGreaterThan(0);
  });

  it('leaves a trigger missing its number to the parser (one flat trigger object keeps the validator small)', () => {
    const missing = { ...JAM, trigger: { type: 'proximity' } };
    expect(errorsFor([missing])).toEqual([]);
    expect(parseHazards([missing])).toEqual([]); // so registry.contract.test.ts fails a map that ships one
  });
});

describe('parseHazards — release (#578 A)', () => {
  const DAM = { id: 'd', kind: 'damRelease', segmentIndex: 4, trigger: { type: 'proximity', distance: 50 } };

  it('keeps a release with its discharge and stage, defaulting the ramp', () => {
    const [h] = parseHazards([{ ...DAM, release: { discharge: 60, stage: 1 } }]);
    expect(h.release).toEqual({ discharge: 60, rampSeconds: 2, stage: 1 });
  });

  it('drops a release without a positive discharge or a stage, keeping the hazard', () => {
    for (const release of [{ discharge: 0, stage: 1 }, { stage: 1 }, { discharge: 60 }, { discharge: 60, stage: -1 }, 'lots']) {
      const parsed = parseHazards([{ ...DAM, release }]);
      expect(parsed).toHaveLength(1);
      expect(parsed[0].release).toBeUndefined();
    }
  });

  it('clamps the discharge to the schema maximum', () => {
    expect(parseHazards([{ ...DAM, release: { discharge: 9000, stage: 1 } }])[0].release?.discharge).toBe(400);
  });
});

describe('level schema: hazards[].release (#578 A)', () => {
  const base = MAP_REGISTRY.lumber.levelData;
  const errorsFor = (hazards: unknown[]) =>
    validateLevel({ ...base, hazards }).errors.filter((e) => e.field.startsWith('hazards'));
  const DAM = { id: 'd', kind: 'damRelease', segmentIndex: 4, trigger: { type: 'proximity', distance: 50 } };

  it('accepts a release and rejects one out of range or with an unknown field', () => {
    expect(errorsFor([{ ...DAM, release: { discharge: 60, rampSeconds: 2, stage: 1 } }])).toEqual([]);
    expect(errorsFor([{ ...DAM, release: { discharge: 900, stage: 1 } }]).length).toBeGreaterThan(0);
    expect(errorsFor([{ ...DAM, release: { discharge: 60, stage: 3 } }]).length).toBeGreaterThan(0);
    expect(errorsFor([{ ...DAM, release: { discharge: 60, stage: 1, colour: 'red' } }]).length).toBeGreaterThan(0);
  });

  it('leaves a release missing its discharge or stage to the parser (keeps the validator small)', () => {
    const missing = { ...DAM, release: { discharge: 60 } };
    expect(errorsFor([missing])).toEqual([]);
    expect(parseHazards([missing])[0]?.release).toBeUndefined(); // so registry.contract.test.ts fails a map that ships one
  });
});
