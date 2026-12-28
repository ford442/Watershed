#!/usr/bin/env node
/**
 * fuzz-seeds — the committed libFuzzer seeds (#575), one per case the
 * finite-or-refused rule closed, written into emscripten/fuzz-seeds/<target>/.
 *
 *   node scripts/fuzz-seeds.mjs           # (re)write the seed files
 *   node scripts/fuzz-seeds.mjs --check   # exit 1 if a committed seed is stale
 *
 * A seed is the byte stream fuzz::Input (emscripten/fuzz_input.h) reads: little-
 * endian u32 draws, in the order each target draws them (clang evaluates call
 * arguments left to right). scripts/native-fuzz.sh passes the seed directory to
 * every run, so these inputs are executed on every run, cached corpus or not.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'emscripten', 'fuzz-seeds');

const f32 = (v) => new Uint32Array(new Float32Array([v]).buffer)[0];
const NAN = 0x7fc00000;
const INF = 0x7f800000;
/** range(lo, hi) draw that lands on `t` in [0, 1]. */
const at = (t) => Math.round(t * 0xffffff);

function bytes(words) {
  const out = new Uint8Array(words.length * 4);
  const view = new DataView(out.buffer);
  words.forEach((w, i) => view.setUint32(i * 4, w >>> 0, true));
  return out;
}

/** forces_fuzz: one batch row whose input float `slot` is `value` (raw bits), the rest physical. */
function forcesRow(slot, value) {
  const words = [1]; // the word forces_fuzz skips
  for (let i = 0; i < 18; i += 1) words.push(f32(0.5)); // calculateWaterForce raw args
  words.push(3, 0); // count: the default branch, pick(1, 64) -> 1 sample
  for (let k = 0; k < 8; k += 1) {
    if (k === slot) words.push(1, value); // coin -> raw
    else words.push(0, at(0.5)); // coin -> range(-50, 50)
  }
  for (let k = 0; k < 10; k += 1) words.push(1); // physical config
  words.push(0, 1); // input not null, flags plane on
  return bytes(words);
}

/** swe_fuzz: a 12 x 10 grid, one applySWEEvent with a finite radius of ~3e38. */
function sweHugeRadius() {
  const words = [11, 9, at(0.4), at(0.2), 1, 0x2545f491, at(0.2), 0]; // w, h, H, dx, bed, state, dryShare, ops=1
  words.push(2); // op: event
  words.push(at(0.5), 1, 0, 0xffffff); // radius: scalar(0, 20), then huge -> range(-1, 1) * 3e38 at the top
  words.push(at(0.5), 1, 1); // strength: scalar, not huge
  words.push(at(0.5), 1, 1); // dt: scalar, not huge
  words.push(1); // dx: not special
  words.push(at(0.5), 1, 1, at(0.5), 1, 1); // originX, originZ
  words.push(1, 1); // H: not special, not huge
  words.push(0); // kind 0
  words.push(at(0.5), 1, 1, at(0.5), 1, 1); // cx, cz
  return bytes(words);
}

/**
 * swe_fuzz: a 12 x 10 grid, one stepShallowWaterTidal (ABI 19) whose tide
 * stage is `down` — [range draw, orSpecial draw(s)].
 */
function sweTide(down) {
  const words = [11, 9, at(0.4), at(0.2), 1, 0x2545f491, at(0.2), 0]; // w, h, H, dx, bed, state, dryShare, ops=1
  words.push(5); // op: tidal step
  words.push(1); // coin: dt up to 0.1 s
  words.push(at(0.5), 1); // dt: scalar, not special
  words.push(1, 1, 1); // g, dx, H: not special
  words.push(at(0.5), 1); // edgeEta: scalar, not special
  words.push(...down);
  return bytes(words);
}

/**
 * routing_fuzz: one segment of raw input, then a tide whose hour and phase are
 * ±3e38: their difference overflows to inf, which must be no tide (ABI 19).
 */
function routingTideOverflow() {
  const words = [3, 0, 2]; // nSeg: default branch, pick(1, 40) -> 1; kind: raw
  words.push(f32(100), f32(0.01), f32(10)); // length, slope, width
  words.push(f32(40)); // steady q
  words.push(0); // lateral coin: none
  words.push(0, 1, f32(40), f32(1)); // steps: 1; coin: routeReach(q, dt)
  words.push(f32(40), f32(40), f32(1), f32(9.80665)); // routedEdgeState
  words.push(f32(1), f32(3e38), f32(12.5), f32(-3e38)); // amplitude, hour, period, phase
  return bytes(words);
}

/**
 * river_voice_fuzz: one voice at 48 kHz, `steps` frames of `kind` (0 physical: one
 * range draw per float; 2 raw: one bit pattern per float), each followed by no
 * reset and a render of `render` = [case, pick] draws (renderCount).
 */
function voiceFrames(kind, floats, render, steps = 1) {
  const words = [0, 0x5eed1234, steps - 1]; // coin: 48 kHz, seed, pick(1, 12)
  for (let s = 0; s < steps; s += 1) {
    words.push(kind);
    for (let i = 0; i < 64; i += 1) words.push(floats(i));
    words.push(1); // no reset
    words.push(...render);
  }
  return bytes(words);
}

/** voice: a raw frame of zeros but for float `slot` (raw bits). */
const voiceRaw = (slot, value) => voiceFrames(2, (i) => (i === slot ? value : 0), [4, 127]);

export const SEEDS = {
  forces: {
    'nan-pos-y': forcesRow(1, NAN),
    'inf-vel-x': forcesRow(3, INF),
    'huge-vel-x': forcesRow(3, f32(3e19)),
  },
  swe: {
    'event-huge-radius': sweHugeRadius(),
    // A NaN tide stage is no tide; one past 2 H is clamped (ABI 19).
    'tide-nan-stage': sweTide([at(0.5), 0, 0]),
    'tide-past-clamp': sweTide([at(1), 1]),
  },
  routing: {
    'tide-overflow-hours': routingTideOverflow(),
  },
  voice: {
    // A NaN dt and an infinite Froude number are WS_REJECTED, a finite dt past
    // VOICE_FRAME_MAX_DT WS_BAD_ARG: none may change what the voice renders.
    'nan-dt': voiceRaw(0, NAN),
    'inf-froude': voiceRaw(8 + 3, INF),
    'huge-dt': voiceRaw(0, f32(1e30)),
    // Every float at the top of its range (discharge 1e6, both splashes 1e4,
    // convergence 1000), four frames, each rendered at VOICE_MAX_RENDER_FRAMES:
    // the bubble pool fills and the limiter holds [-1, 1].
    'max-frame-max-render': voiceFrames(0, () => at(1), [3, 8192 - 129], 4),
    // A render count past VOICE_MAX_RENDER_FRAMES is WS_BAD_ARG, a negative one WS_REJECTED.
    'render-past-cap': voiceFrames(0, () => at(0.5), [2, 0]),
    'render-negative': voiceFrames(0, () => at(0.5), [1, 0]),
    // A NaN sample rate: createVoice refuses it (0), and nothing else runs.
    'nan-rate': bytes([1, at(0.5), 0, 0]),
  },
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes('--check');
  const stale = [];
  for (const [target, seeds] of Object.entries(SEEDS)) {
    mkdirSync(join(dir, target), { recursive: true });
    for (const [name, data] of Object.entries(seeds)) {
      const path = join(dir, target, name);
      if (check) {
        let current = null;
        try { current = readFileSync(path); } catch { /* missing */ }
        if (!current || Buffer.compare(current, Buffer.from(data)) !== 0) stale.push(`${target}/${name}`);
      } else writeFileSync(path, data);
    }
  }
  if (stale.length) {
    console.error(`[fuzz-seeds] stale: ${stale.join(', ')} (node scripts/fuzz-seeds.mjs)`);
    process.exit(1);
  }
}
