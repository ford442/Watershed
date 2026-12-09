/**
 * ghostCodec byte goldens (#574 D.5): the recorded meander run
 * (verification/fixtures/headless/meander_run.wsghost) decoded, re-encoded both
 * ways and base64'd, each pinned as a SHA-256. The strict-buffers fixes to
 * ghostCodec.ts may not move a `.wsghost` byte. The payload layout is versioned
 * (GHOST_PAYLOAD_LAYOUT, the v4 header); this pins the bytes within it.
 *
 * Regenerate deliberately: `GOLDENS_PRINT=1 pnpm exec vitest run ghostCodecGolden`.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decodeGhost,
  decodeGhostFromBase64,
  encodeGhostBuffer,
  encodeGhostSamples,
  encodeGhostToBase64,
  GHOST_FLOATS_PER_SAMPLE,
  type GhostSample,
} from './ghostCodec';
import { decodeInputFrame, createInputFrame } from '../../input/InputFrame';

interface Digest {
  hash: string;
  length: number;
  byteLength: number;
}

const digest = (bytes: Uint8Array, length: number): Digest => ({
  hash: createHash('sha256').update(bytes).digest('hex'),
  length,
  byteLength: bytes.byteLength,
});
const f32 = (a: Float32Array) => digest(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), a.length);
const text = (s: string) => digest(new TextEncoder().encode(s), s.length);

const GOLDENS: Record<string, Digest> = {
  payload: { hash: '855bc3f122a65d1df3559c7121115caef7d4ebe947e5959e39f38f3c4c7ee483', length: 19132, byteLength: 19132 },
  decoded: { hash: '956bb079bbf25d9fbff202af37c1fb1140783a20577d9ac21e91ce4b1d4e8eb4', length: 3585, byteLength: 14340 },
  encodeGhostBuffer: { hash: '930b5b6b2a3a8571ec071345a8f66e2d40154eb234693c091e307915e26afad9', length: 3587, byteLength: 14348 },
  encodeGhostSamples: { hash: '930b5b6b2a3a8571ec071345a8f66e2d40154eb234693c091e307915e26afad9', length: 3587, byteLength: 14348 },
  'decode(encodeGhostBuffer)': { hash: '956bb079bbf25d9fbff202af37c1fb1140783a20577d9ac21e91ce4b1d4e8eb4', length: 3585, byteLength: 14340 },
  base64: { hash: '855bc3f122a65d1df3559c7121115caef7d4ebe947e5959e39f38f3c4c7ee483', length: 19132, byteLength: 19132 },
};

function computeGoldens(): Record<string, Digest> {
  const file = JSON.parse(
    readFileSync(join(__dirname, '../../../verification/fixtures/headless/meander_run.wsghost'), 'utf8'),
  ) as { ghostData: string };
  const decoded = decodeGhostFromBase64(file.ghostData)!;
  const { samples, sampleCount } = decoded;

  const fromBuffer = encodeGhostBuffer(samples, sampleCount);
  const objects: GhostSample[] = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const o = i * GHOST_FLOATS_PER_SAMPLE;
    objects.push({
      px: samples[o]!, py: samples[o + 1]!, pz: samples[o + 2]!,
      qx: samples[o + 3]!, qy: samples[o + 4]!, qz: samples[o + 5]!, qw: samples[o + 6]!,
      input: decodeInputFrame(samples, o + 7, createInputFrame()),
    });
  }
  const fromSamples = encodeGhostSamples(objects);
  return {
    payload: text(file.ghostData),
    decoded: f32(samples),
    encodeGhostBuffer: f32(fromBuffer),
    encodeGhostSamples: f32(fromSamples),
    'decode(encodeGhostBuffer)': f32(decodeGhost(fromBuffer)!.samples),
    base64: text(encodeGhostToBase64(fromBuffer)),
  };
}

describe('ghostCodec goldens — meander_run.wsghost', () => {
  const actual = computeGoldens();
  if (process.env['GOLDENS_PRINT'] === '1') console.log(JSON.stringify(actual, null, 2));

  it('covers every golden', () => {
    expect(Object.keys(actual).sort()).toEqual(Object.keys(GOLDENS).sort());
  });

  it('re-encoding the recorded run gives back its payload', () => {
    expect(actual['base64']).toEqual(actual['payload']);
  });

  it.each(Object.keys(GOLDENS))('%s', (key) => {
    expect(actual[key]).toEqual(GOLDENS[key]);
  });
});
