/**
 * payloadCodec.ts — a JSON document as base64url(deflate(canonical JSON)), bounded.
 *
 * What a `#challenge=` link and the `.wschallenge` / `.wsprofile` envelopes carry
 * (`riverShare.ts` does the same for a river; this one takes the noun for its error
 * messages). fflate rides it, so it is only ever imported from lazy chunks.
 *
 * Decoding is defensive: the characters are checked before base64, the inflate is
 * fed in small pieces so a deflate bomb stops at `maxInflatedBytes`, and the result
 * must be JSON. Every failure is an `Error` whose message is fit for a menu.
 */
import { Inflate, deflateSync, strFromU8, strToU8 } from 'fflate';
import { canonicalJson } from '../../utils/canonicalJson';

export const ENVELOPE_ENCODING = 'deflate-base64url';

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(text: string, noun: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error(`That ${noun} is damaged (it has characters it never carries).`);
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw new Error(`That ${noun} is damaged (it is not base64url).`);
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** Inflate with a ceiling: fed in small pieces so a deflate bomb stops at `maxBytes`. */
export function inflateBounded(data: Uint8Array, maxBytes: number, noun: string): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  const tooBig = `That ${noun} is larger than the game ever makes.`;
  const inflater = new Inflate((chunk) => {
    total += chunk.length;
    if (total > maxBytes) throw new Error(tooBig);
    parts.push(chunk);
  });
  const STEP = 256;
  try {
    for (let i = 0; i < data.length; i += STEP) inflater.push(data.subarray(i, Math.min(data.length, i + STEP)), i + STEP >= data.length);
    if (data.length === 0) inflater.push(data, true);
  } catch (err) {
    if (err instanceof Error && err.message === tooBig) throw err;
    throw new Error(`That ${noun} is damaged (it does not decompress).`, { cause: err });
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** base64url(deflate(canonical JSON of `value`)). */
export function encodePayload(value: unknown): string {
  return bytesToBase64Url(deflateSync(strToU8(canonicalJson(value)), { level: 9 }));
}

export interface DecodeLimits {
  /** Longest encoded payload accepted, in characters. */
  maxChars: number;
  /** Largest inflated document, in bytes. */
  maxInflatedBytes: number;
}

/** The JSON document a payload carries (not yet validated as anything). */
export function decodePayload(payload: string, noun: string, limits: DecodeLimits): unknown {
  const trimmed = payload.trim();
  if (trimmed.length === 0) throw new Error(`That ${noun} is empty.`);
  if (trimmed.length > limits.maxChars) throw new Error(`That ${noun} is far too long to be one the game made.`);
  const text = strFromU8(inflateBounded(base64UrlToBytes(trimmed, noun), limits.maxInflatedBytes, noun));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`That ${noun} is damaged (its contents are not JSON).`);
  }
}

/** The value of `key=` in a fragment (`#a=1&key=…`), or null. */
export function fragmentParam(hash: string, key: string): string | null {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  for (const part of body.split('&')) {
    if (part.startsWith(`${key}=`)) {
      const v = part.slice(key.length + 1);
      return v.length > 0 ? v : null;
    }
  }
  return null;
}

/** `{ <tag>: version, encoding, name?, data }` — the envelope a share file wraps its payload in. */
export interface Envelope {
  encoding: typeof ENVELOPE_ENCODING;
  name?: string;
  data: string;
}

export function isEnvelopeOf(raw: unknown, tag: string): raw is Envelope & Record<string, unknown> {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw) && tag in raw;
}
