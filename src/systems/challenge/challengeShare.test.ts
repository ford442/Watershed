import { deflateSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import glacialLevel from '../../maps/glacial_source.json';
import { exportGhostToJson, type WsGhostFile } from '../ghost/ghostExport';
import { constantWeatherScript } from '../weather/weatherScript';
import { DEFAULT_RUN_CONDITIONS, type RunConditions } from '../journey/runSessionTypes';
import type { LevelData } from '../map/MapSystem.types';
import {
  CHALLENGE_LINK_MAX_CHARS,
  ChallengeError,
  challengeFileName,
  challengeFragment,
  createChallenge,
  decodeChallengePayload,
  encodeChallengeFile,
  encodeChallengePayload,
  parseChallenge,
  parseChallengeFile,
  shareChallenge,
  type Challenge,
} from './challengeShare';

const conditions: RunConditions = { ...DEFAULT_RUN_CONDITIONS, weatherScript: constantWeatherScript({ type: 'rain', intensity: 0.6 }) };

const ghostOf = (over: Partial<WsGhostFile> = {}, runConditions: RunConditions = conditions): WsGhostFile => ({
  ...(JSON.parse(
    exportGhostToJson(
      'meander',
      82_345,
      'AAECAwQFBgc',
      [{ segmentIndex: 0, tMs: 9_000, speed: 12 }],
      { launchHour: 14, hydroEventHash: 'abc123', qualityPreset: 'high' },
      { vehicle: 'runner', conditions: runConditions },
    ),
  ) as WsGhostFile),
  ...over,
});

const challenge = (over: Partial<Challenge> = {}): Challenge => ({
  map: 'meander',
  launchHour: 14,
  conditions,
  vehicle: 'runner',
  name: 'Beat my rain run',
  ghost: ghostOf(),
  ...over,
});

const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (err instanceof ChallengeError) return err.code;
    throw err;
  }
  return 'none';
};

describe('challenge links and files', () => {
  it('round-trips through a link payload', () => {
    const c = challenge();
    expect(decodeChallengePayload(encodeChallengePayload(c))).toEqual(c);
  });

  it('round-trips through a .wschallenge file', () => {
    const c = challenge();
    const text = encodeChallengeFile(c);
    expect(JSON.parse(text)).toMatchObject({ wschallenge: 1, encoding: 'deflate-base64url', name: 'Beat my rain run' });
    expect(parseChallengeFile(text)).toEqual(c);
  });

  it('shares a link whose fragment reads back, and sends a huge one to a file', () => {
    const made = challenge();
    const share = shareChallenge(made, 'https://example.test/watershed/');
    expect(share.kind).toBe('link');
    if (share.kind !== 'link') return;
    expect(share.url.startsWith('https://example.test/watershed/#challenge=')).toBe(true);
    const fragment = challengeFragment(share.url.slice(share.url.indexOf('#')));
    expect(decodeChallengePayload(fragment!)).toEqual(made);

    // A ghost the size of a long run does not fit a link.
    let x = 123456789;
    const noise = Array.from({ length: 200_000 }, () => {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5; // xorshift32: incompressible enough
      return String.fromCharCode(33 + ((x >>> 0) % 90));
    }).join('');
    const big = challenge({ ghost: ghostOf({ ghostData: noise }) });
    const bigShare = shareChallenge(big, 'https://example.test/');
    expect(bigShare.kind).toBe('too-large');
    expect(bigShare.payloadChars).toBeGreaterThan(CHALLENGE_LINK_MAX_CHARS);
    // …but the same challenge is still a file.
    expect(parseChallengeFile(encodeChallengeFile(big)).ghost?.ghostData.length).toBe(200_000);
  });

  it('carries a player river, validated, and races on it with no ghost', () => {
    const river = glacialLevel as unknown as LevelData;
    const c: Challenge = { map: 'glacial', river, launchHour: 6, conditions: DEFAULT_RUN_CONDITIONS, vehicle: 'runner' };
    const back = decodeChallengePayload(encodeChallengePayload(c));
    expect(back.river?.segments.length).toBe(river.segments.length);
    expect(back.ghost).toBeUndefined();
  });

  it('refuses a river that is not a level', () => {
    const doc = { map: 'meander', launchHour: 6, conditions, river: { segments: 'no' } };
    expect(refusal(() => parseChallenge(doc))).toBe('bad-river');
  });

  it('names the fragment only when it is there', () => {
    expect(challengeFragment('')).toBeNull();
    expect(challengeFragment('#river=abc')).toBeNull();
    expect(challengeFragment('#x=1&challenge=zzz')).toBe('zzz');
  });

  it('names the file after the challenge and its hour', () => {
    expect(challengeFileName(challenge())).toBe('Beat my rain run_H14.wschallenge');
    const unnamed = challenge();
    delete unnamed.name;
    expect(challengeFileName(unnamed)).toBe('meander_H14.wschallenge');
  });
});

describe('fairness is enforced on read and on make', () => {
  it('refuses a ghost from another launch hour', () => {
    expect(refusal(() => createChallenge(challenge({ launchHour: 15 })))).toBe('ghost-hour');
    expect(refusal(() => parseChallenge({ ...challenge(), launchHour: 15 }))).toBe('ghost-hour');
  });

  it('refuses a ghost from other weather', () => {
    const dry = { ...DEFAULT_RUN_CONDITIONS };
    expect(refusal(() => parseChallenge({ ...challenge(), conditions: dry }))).toBe('ghost-conditions');
  });

  it('refuses a ghost from a different Today’s River day', () => {
    const a = { ...conditions, dailyKey: '2026-12-10' };
    expect(refusal(() => parseChallenge({ ...challenge(), conditions: a }))).toBe('ghost-conditions');
  });

  it('refuses an assisted ghost', () => {
    expect(refusal(() => parseChallenge({ ...challenge(), ghost: ghostOf({ assists: 2 }) }))).toBe('ghost-assisted');
  });

  it('refuses a ghost with no fairness keys', () => {
    const { launchHour: _l, hydroEventHash: _h, ...bare } = ghostOf();
    expect(refusal(() => parseChallenge({ ...challenge(), ghost: bare }))).toBe('ghost-unverified');
  });

  it('refuses a ghost from another vehicle', () => {
    expect(refusal(() => parseChallenge({ ...challenge(), vehicle: 'raft' }))).toBe('ghost-vehicle');
  });

  it('refuses a ghost recorded on another map', () => {
    expect(refusal(() => parseChallenge({ ...challenge(), map: 'glacial' }))).toBe('ghost-map');
  });

  it('refuses a ghost that is not a ghost', () => {
    expect(refusal(() => parseChallenge({ ...challenge(), ghost: { nope: 1 } }))).toBe('bad-ghost');
  });
});

describe('damaged input never throws anything but a message', () => {
  it('reports a bad payload in words', () => {
    expect(() => decodeChallengePayload('')).toThrow(/empty/);
    expect(() => decodeChallengePayload('not base64 !!')).toThrow(/damaged/);
    expect(() => decodeChallengePayload('AAAA')).toThrow(/damaged/);
  });

  it('refuses a deflate bomb before inflating it all', () => {
    // 8 MB of zeros deflates to a few kB — over the inflated ceiling.
    const doc = JSON.stringify({ pad: '0'.repeat(8 * 1024 * 1024) });
    const payload = Buffer.from(deflateSync(strToU8(doc), { level: 9 })).toString('base64url');
    expect(() => decodeChallengePayload(payload)).toThrow(/larger than the game ever makes/);
  });

  it('refuses a file of the wrong kind or version', () => {
    expect(refusal(() => parseChallengeFile('{nope'))).toBe('malformed');
    expect(refusal(() => parseChallengeFile('{"wsriver":2}'))).toBe('malformed');
    expect(refusal(() => parseChallengeFile('{"wschallenge":2,"encoding":"deflate-base64url","data":"x"}'))).toBe('version');
    expect(refusal(() => parseChallengeFile('{"wschallenge":1,"encoding":"zip","data":"x"}'))).toBe('malformed');
  });

  it('refuses a document with no map or a bad hour', () => {
    expect(refusal(() => parseChallenge({ launchHour: 6, conditions }))).toBe('malformed');
    expect(refusal(() => parseChallenge({ map: 'meander', launchHour: 30, conditions }))).toBe('malformed');
    expect(refusal(() => parseChallenge({ map: 'meander', launchHour: 6, conditions: { bad: 1 } }))).toBe('malformed');
    expect(refusal(() => parseChallenge(null))).toBe('malformed');
  });
});
