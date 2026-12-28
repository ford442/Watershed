/**
 * ghostCodec.ts — Delta-encoded ghost trajectory compression for the saved PB (device store).
 *
 * A sample is 15 floats: 7 pose — position (x,y,z) + quaternion (x,y,z,w),
 * delta-encoded (first sample absolute, the rest deltas from the previous) —
 * then 8 input floats, absolute: the InputHub's ghost latch for that 100 ms
 * window in the InputFrame layout (see src/input/InputFrame.ts), with PAUSE
 * masked out so a replay can never pause the viewer's game.
 *
 * A v4 payload opens with a 2-float header `[GHOST_V4_MAGIC, 4]`; anything
 * without it is a headerless v1–v3 payload (stride 7, poses only). Decoding
 * always yields stride-15 samples, the input slots of a v3 payload zero-filled,
 * so playback reads one layout whatever was stored.
 *
 * Codec version history (this is also the `.wsghost` file format version —
 * see ghostExport.ts):
 *   1 — Initial release: 7-float delta-encoded samples, base64 payload.
 *   2 — `.wsghost` gains an optional `splits[]` array (checkpoint times next
 *       to the pose payload). The 7-float pose encoding is unchanged, so a v1
 *       file is a valid v2 file with no splits — see importGhostFromJson's
 *       `codecVersion <= GHOST_CODEC_VERSION` acceptance rule.
 *   3 — optional launchHour / hydroEventHash / qualityPreset fairness fields.
 *   4 — #486 A: each sample carries the 8-float input track (stride 7 → 15),
 *       behind the v4 header. v1–v3 payloads still decode.
 *   5 — #522 A: `.wsghost` gains an optional `hazards[]` log (each hazard's
 *       phase changes and hits on the ghost clock, next to `splits[]`). The
 *       sample payload is unchanged: its header still says 4
 *       (GHOST_PAYLOAD_LAYOUT), so a v5 payload and a v4 one are the same bytes.
 *   6 — #624 C: `.wsghost` gains an optional `vehicleEvents[]` (`{ step, mode }`: each
 *       vehicle-mode transition — capsize, swim, reboard, portage — on the SimCore step clock);
 *       `vehicle` stays the vehicle the run started on. The input track's button bits widen to
 *       STROKE and CLIMB (InputFrame). The payload layout is unchanged (still 4), so v1–v5 files
 *       import as they did, with no vehicle events.
 *   7 — #659 C.2: an edge-angle channel for a vehicle that has one (the kayak). A track that
 *       carries any non-zero edge is written with payload layout 7 (stride 16: the 15 floats,
 *       then the edge in radians, right positive, absolute). Every other track is written as
 *       before, layout 4, byte for byte; v1–v6 files import as they did, with edge 0.
 */

import {
  createInputFrame,
  decodeInputFrame,
  encodeInputFrame,
  GHOST_BUTTON_MASK,
  INPUT_FRAME_FLOATS,
  type InputFrame,
} from '../../input/InputFrame';

export const GHOST_CODEC_VERSION = 7 as const;
/**
 * Version the sample payload's header carries: the layout of the floats, which
 * a file-level addition (v5's `hazards[]`) does not change. Bump it only with
 * the stride or the encoding.
 */
export const GHOST_PAYLOAD_LAYOUT = 4 as const;
/** The layout of a payload with an edge channel (v7). */
export const GHOST_EDGE_PAYLOAD_LAYOUT = 7 as const;
/** Pose floats per sample (position + quaternion), delta-encoded. */
export const GHOST_POSE_FLOATS = 7;
/** Input floats per sample (InputFrame layout), absolute. */
export const GHOST_INPUT_FLOATS = INPUT_FRAME_FLOATS;
/** Stride of a decoded sample, and of a layout 4 payload. */
export const GHOST_FLOATS_PER_SAMPLE = GHOST_POSE_FLOATS + GHOST_INPUT_FLOATS;
/** Stride of a layout 7 payload: the sample, then its edge angle. */
export const GHOST_EDGE_FLOATS_PER_SAMPLE = GHOST_FLOATS_PER_SAMPLE + 1;
export const GHOST_BYTES_PER_SAMPLE = GHOST_FLOATS_PER_SAMPLE * 4;
/** Stride of a headerless v1–v3 payload. */
export const GHOST_V3_FLOATS_PER_SAMPLE = GHOST_POSE_FLOATS;
/** −2^127: exact in float32, and no pose ever sits there, so it marks a v4 header. */
export const GHOST_V4_MAGIC = -(2 ** 127);
export const GHOST_V4_HEADER_FLOATS = 2;
export const GHOST_SAMPLE_HZ = 10;
export const GHOST_SAMPLE_INTERVAL = 1 / GHOST_SAMPLE_HZ;

export interface GhostSample {
  px: number;
  py: number;
  pz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  /** Input latched over this sample's window. Absent → neutral input. */
  input?: Readonly<InputFrame>;
  /** Edge angle (rad, right positive). Absent → level. */
  edge?: number;
}

/** One authored-checkpoint split recorded during a timed run. */
export interface RunSplitEntry {
  /** Segment index the checkpoint belongs to (matches `segment-enter` detail). */
  segmentIndex: number;
  /** Elapsed run time at the checkpoint, in ms — same clock as the ghost recorder. */
  tMs: number;
  /** Vehicle speed at the checkpoint (m/s), for context in the results table. */
  speed: number;
}

export interface DecodedGhost {
  /** Absolute samples, GHOST_FLOATS_PER_SAMPLE floats each. */
  samples: Float32Array;
  sampleCount: number;
  /** Edge angle per sample (rad); zeros for a track with no edge channel. */
  edge: Float32Array;
  /** Payload layout it was written with: 3 covers every headerless v1–v3 payload, 4 and 7 the headed ones. */
  codecVersion: 3 | 4 | 7;
}

function isFiniteSample(sample: GhostSample): boolean {
  return (
    Number.isFinite(sample.px) &&
    Number.isFinite(sample.py) &&
    Number.isFinite(sample.pz) &&
    Number.isFinite(sample.qx) &&
    Number.isFinite(sample.qy) &&
    Number.isFinite(sample.qz) &&
    Number.isFinite(sample.qw)
  );
}

function writeHeader(out: Float32Array, layout: 4 | 7): void {
  out[0] = GHOST_V4_MAGIC;
  out[1] = layout;
}

/** Pack absolute samples into a headed payload (pose delta-encoded, input and edge absolute). */
export function encodeGhostSamples(samples: GhostSample[]): Float32Array {
  if (samples.length === 0) return new Float32Array(0);

  const edged = samples.some((s) => (s.edge ?? 0) !== 0);
  const stride = edged ? GHOST_EDGE_FLOATS_PER_SAMPLE : GHOST_FLOATS_PER_SAMPLE;
  const out = new Float32Array(GHOST_V4_HEADER_FLOATS + samples.length * stride);
  writeHeader(out, edged ? GHOST_EDGE_PAYLOAD_LAYOUT : GHOST_PAYLOAD_LAYOUT);
  let prev = samples[0]!;

  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]!;
    if (!isFiniteSample(sample)) continue;

    const offset = GHOST_V4_HEADER_FLOATS + i * stride;
    if (edged) out[offset + GHOST_FLOATS_PER_SAMPLE] = sample.edge ?? 0;
    if (i === 0) {
      out[offset] = sample.px;
      out[offset + 1] = sample.py;
      out[offset + 2] = sample.pz;
      out[offset + 3] = sample.qx;
      out[offset + 4] = sample.qy;
      out[offset + 5] = sample.qz;
      out[offset + 6] = sample.qw;
    } else {
      out[offset] = sample.px - prev.px;
      out[offset + 1] = sample.py - prev.py;
      out[offset + 2] = sample.pz - prev.pz;
      out[offset + 3] = sample.qx - prev.qx;
      out[offset + 4] = sample.qy - prev.qy;
      out[offset + 5] = sample.qz - prev.qz;
      out[offset + 6] = sample.qw - prev.qw;
    }
    if (sample.input) {
      encodeInputFrame(sample.input, out, offset + GHOST_POSE_FLOATS, GHOST_BUTTON_MASK);
    }
    prev = sample;
  }

  return out;
}

/**
 * Pack the recorder's ring buffer (sampleCount × 15 absolute floats: pose then
 * input, and its edge track when the vehicle has one) into a headed payload.
 * Non-finite poses are skipped (left zero), as in encodeGhostSamples.
 */
export function encodeGhostBuffer(buffer: Float32Array, sampleCount: number, edges?: Float32Array): Float32Array {
  if (sampleCount <= 0) return new Float32Array(0);
  // The recorder's ring is GHOST_MAX_SAMPLES long and writeIndex stops there.
  if (buffer.length < sampleCount * GHOST_FLOATS_PER_SAMPLE) {
    throw new RangeError('encodeGhostBuffer: short buffer');
  }

  const edged = !!edges && edges.subarray(0, sampleCount).some((e) => e !== 0);
  const stride = edged ? GHOST_EDGE_FLOATS_PER_SAMPLE : GHOST_FLOATS_PER_SAMPLE;
  const out = new Float32Array(GHOST_V4_HEADER_FLOATS + sampleCount * stride);
  writeHeader(out, edged ? GHOST_EDGE_PAYLOAD_LAYOUT : GHOST_PAYLOAD_LAYOUT);
  let prevOffset = -1;
  for (let i = 0; i < sampleCount; i += 1) {
    const src = i * GHOST_FLOATS_PER_SAMPLE;
    let finite = true;
    for (let j = 0; j < GHOST_POSE_FLOATS; j += 1) {
      if (!Number.isFinite(buffer[src + j])) finite = false;
    }
    if (!finite) continue;

    const dst = GHOST_V4_HEADER_FLOATS + i * stride;
    if (edged) out[dst + GHOST_FLOATS_PER_SAMPLE] = edges[i]!;
    for (let j = 0; j < GHOST_POSE_FLOATS; j += 1) {
      out[dst + j] = i === 0 ? buffer[src + j]! : buffer[src + j]! - buffer[prevOffset + j]!;
    }
    for (let j = GHOST_POSE_FLOATS; j < GHOST_FLOATS_PER_SAMPLE; j += 1) {
      out[dst + j] = buffer[src + j]!;
    }
    // Ring-buffer writers already mask; re-mask so a payload never carries PAUSE.
    const b = dst + GHOST_POSE_FLOATS + 6;
    out[b] = Math.round(out[b]!) & GHOST_BUTTON_MASK;
    prevOffset = src;
  }
  return out;
}

/** The headed layout, or 3 for a headerless v1–v3 payload. */
function payloadLayout(encoded: Float32Array): 3 | 4 | 7 {
  if (encoded.length < GHOST_V4_HEADER_FLOATS || encoded[0] !== GHOST_V4_MAGIC) return 3;
  if (encoded[1] === GHOST_PAYLOAD_LAYOUT) return GHOST_PAYLOAD_LAYOUT;
  if (encoded[1] === GHOST_EDGE_PAYLOAD_LAYOUT) return GHOST_EDGE_PAYLOAD_LAYOUT;
  return 3;
}

/** Decode a headed payload, or a headerless v1–v3 one (input slots zero-filled). */
export function decodeGhost(encoded: Float32Array): DecodedGhost | null {
  if (encoded.length === 0) {
    return { samples: new Float32Array(0), edge: new Float32Array(0), sampleCount: 0, codecVersion: GHOST_PAYLOAD_LAYOUT };
  }

  const layout = payloadLayout(encoded);
  const headed = layout !== 3;
  const base = headed ? GHOST_V4_HEADER_FLOATS : 0;
  const stride =
    layout === 7 ? GHOST_EDGE_FLOATS_PER_SAMPLE : headed ? GHOST_FLOATS_PER_SAMPLE : GHOST_V3_FLOATS_PER_SAMPLE;
  const body = encoded.length - base;
  if (body % stride !== 0) return null;

  const sampleCount = body / stride;
  const samples = new Float32Array(sampleCount * GHOST_FLOATS_PER_SAMPLE);
  const edge = new Float32Array(sampleCount);

  // body is a whole number of strides, so src + j < encoded.length throughout.
  for (let i = 0; i < sampleCount; i += 1) {
    const src = base + i * stride;
    const dst = i * GHOST_FLOATS_PER_SAMPLE;
    for (let j = 0; j < GHOST_POSE_FLOATS; j += 1) {
      samples[dst + j] = i === 0 ? encoded[src + j]! : samples[dst + j - GHOST_FLOATS_PER_SAMPLE]! + encoded[src + j]!;
    }
    if (layout === 7) edge[i] = encoded[src + GHOST_FLOATS_PER_SAMPLE]!;
    if (headed) {
      for (let j = GHOST_POSE_FLOATS; j < GHOST_FLOATS_PER_SAMPLE; j += 1) {
        samples[dst + j] = encoded[src + j]!;
      }
    }
  }

  return { samples, edge, sampleCount, codecVersion: layout };
}

/** Read sample `index`'s input track into `into` (neutral for a v3 ghost). */
export function readGhostInput(ghost: DecodedGhost, index: number, into: InputFrame = createInputFrame()): InputFrame {
  return decodeInputFrame(ghost.samples, index * GHOST_FLOATS_PER_SAMPLE + GHOST_POSE_FLOATS, into);
}

export function encodeGhostToBase64(encoded: Float32Array): string {
  const bytes = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

export function decodeGhostFromBase64(payload: string): DecodedGhost | null {
  if (!payload) return null;
  try {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const floats = new Float32Array(bytes.buffer);
    return decodeGhost(floats);
  } catch {
    return null;
  }
}
