/**
 * riverVoiceFrame.ts — the river voice's VoiceFrame, from the field the sim
 * worker just stepped.
 *
 * 64 floats (emscripten/voice_abi.def documents the layout): a header — the
 * step's dt, the routed discharge into the player's chain segment and the
 * nominal one, the splash volume that entered the field left and right of the
 * listener this step, the listener's height over the water, the wet share
 * around it and its speed relative to the water — then eight bands, the cells
 * left / right of the listener's heading in four distance rings (0-4, 4-10,
 * 10-20, 20-40 m), each as
 *
 *   coverage     wet cells / cells in the band (the grid's cells only)
 *   depth        mean depth H + η − b of the wet cells (m)
 *   speed        mean |(u, w)| (m/s)
 *   froude       mean |v| / √(g·d): < 1 tranquil, > 1 supercritical
 *   breaking     mean of sat((Fr − 0.8) / 0.7) · sat(|∇η| / 0.08): fast water
 *                over a steep surface — a hydraulic jump, a standing wave
 *   roughness    mean |η − the mean η of its four neighbours| (m): cell-scale
 *                relief, blind to a smooth slope
 *   convergence  mean −∇·(u, w) (1/s): water piling up (a plunge, a jump)
 *
 * Every value is clamped into its documented range (NaN to the range's low
 * end), so a frame from this function is never refused by the voice. Pure over
 * its inputs; the scratch below is written before it is read.
 */
import {
  VOICE_BAND_STRIDE,
  VOICE_BANDS,
  VOICE_FRAME_FLOATS,
  VOICE_FRAME_HEADER,
  VOICE_FRAME_MAX_DT,
  VOICE_RINGS,
} from '../systems/audio/riverVoice/voiceAbi.generated';

/** Outer edge of each distance ring (m). */
export const VOICE_RING_EDGES = [4, 10, 20, 40] as const;
/** A cell is audible water above this depth (m): thinner films are the bank's. */
export const VOICE_WET_DEPTH = 0.02;
/** At most about this many cells are visited per frame (a coarser stride past it). */
export const VOICE_MAX_SAMPLES = 3000;

const RADIUS = VOICE_RING_EDGES[VOICE_RINGS - 1]!;
/** Per-band accumulators: count wet depth speed froude breaking relief convergence. */
const ACC = 8;

/** The SWE field the frame is built from (the sim worker's live grid). */
export interface VoiceField {
  h: ArrayLike<number>;
  u: ArrayLike<number>;
  w: ArrayLike<number>;
  b: ArrayLike<number>;
  width: number;
  height: number;
  /** Cell size (m); cell (i, j) is centred at origin + (i, j) · dx. */
  dx: number;
  originX: number;
  originZ: number;
  /** Still-water depth over a zero bed (m). */
  H: number;
  g: number;
}

/** Where the voice listens from: the STEP's listener (simWorkerProtocol.ts). */
export interface VoiceFrameListener {
  x: number;
  z: number;
  /** Unit heading on XZ. */
  fx: number;
  fz: number;
  /** Listener velocity on XZ (m/s). */
  vx: number;
  vz: number;
  /** Listener Y over the still-water sheet under it (m); η at the listener is subtracted here. */
  heightAboveSheet: number;
  /** Splash energy the field did not take (a paddle blade, a hull slap), by side. */
  splashLeft?: number;
  splashRight?: number;
}

export interface VoiceFrameStep {
  dt: number;
  /** Routed discharge into the player's segment (m³/s). */
  discharge: number;
  /** The discharge the rumble is heard against (ROUTING_NOMINAL_DISCHARGE). */
  dischargeRef: number;
  /** The step's surface ops: (cell index, η added) pairs — the splashes. */
  surface: ArrayLike<number>;
}

const clamp = (x: number, lo: number, hi: number) => (x > lo ? (x < hi ? x : hi) : lo);
const sat = (x: number) => clamp(x, 0, 1);

// run-state: scratch — every slot is zeroed at the top of computeVoiceFrame before it is read
const acc = new Float64Array(VOICE_BANDS * ACC);

/** Ring of a squared distance, or -1 past the outer edge. */
function ringOf(d2: number): number {
  for (let r = 0; r < VOICE_RINGS; r += 1) {
    const edge = VOICE_RING_EDGES[r]!;
    if (d2 <= edge * edge) return r;
  }
  return -1;
}

/**
 * Build the frame into `out` (VOICE_FRAME_FLOATS floats) and return it.
 * Side 0 is left of the heading, 1 right (right = (−fz, fx) on XZ).
 */
export function computeVoiceFrame(
  out: Float32Array,
  field: VoiceField,
  listener: VoiceFrameListener,
  step: VoiceFrameStep,
): Float32Array {
  out.fill(0);
  acc.fill(0);
  const { h, u, w, b, width: W, height: Z, dx, originX, originZ, H, g } = field;
  const rightX = -listener.fz;
  const rightZ = listener.fx;
  const n = W * Z;
  const ok =
    W > 0 && Z > 0 && dx > 0 && h.length >= n && u.length >= n && w.length >= n && b.length >= n &&
    Number.isFinite(listener.x) && Number.isFinite(listener.z) && Number.isFinite(originX) && Number.isFinite(originZ);

  let etaHere = 0;
  let waterU = 0;
  let waterW = 0;
  if (ok) {
    const gx = (listener.x - originX) / dx;
    const gz = (listener.z - originZ) / dx;
    const reach = RADIUS / dx;
    const x0 = Math.max(0, Math.floor(gx - reach));
    const x1 = Math.min(W - 1, Math.ceil(gx + reach));
    const z0 = Math.max(0, Math.floor(gz - reach));
    const z1 = Math.min(Z - 1, Math.ceil(gz + reach));
    const visits = Math.max(0, x1 - x0 + 1) * Math.max(0, z1 - z0 + 1);
    const stride = Math.max(1, Math.ceil(Math.sqrt(visits / VOICE_MAX_SAMPLES)));
    const wetAt = (k: number) => H + h[k]! - b[k]! > VOICE_WET_DEPTH;
    for (let j = z0; j <= z1; j += stride) {
      const rz = originZ + j * dx - listener.z;
      for (let i = x0; i <= x1; i += stride) {
        const rx = originX + i * dx - listener.x;
        const ring = ringOf(rx * rx + rz * rz);
        if (ring < 0) continue;
        const side = rx * rightX + rz * rightZ >= 0 ? 1 : 0;
        const a = (side * VOICE_RINGS + ring) * ACC;
        acc[a]! += 1;
        const k = j * W + i;
        const depth = H + h[k]! - b[k]!;
        if (!(depth > VOICE_WET_DEPTH)) continue;
        // Neighbours: a dry one (or the grid's edge) stands in with this cell's own
        // value, so a bank's pinned η is not read as a wave.
        const kl = i > 0 && wetAt(k - 1) ? k - 1 : k;
        const kr = i < W - 1 && wetAt(k + 1) ? k + 1 : k;
        const kd = j > 0 && wetAt(k - W) ? k - W : k;
        const ku = j < Z - 1 && wetAt(k + W) ? k + W : k;
        const spanX = ((kr === k ? 0 : 1) + (kl === k ? 0 : 1)) * dx;
        const spanZ = ((ku === k ? 0 : 1) + (kd === k ? 0 : 1)) * dx;
        const slopeX = spanX > 0 ? (h[kr]! - h[kl]!) / spanX : 0;
        const slopeZ = spanZ > 0 ? (h[ku]! - h[kd]!) / spanZ : 0;
        const divergence = (spanX > 0 ? (u[kr]! - u[kl]!) / spanX : 0) + (spanZ > 0 ? (w[ku]! - w[kd]!) / spanZ : 0);
        const speed = Math.hypot(u[k]!, w[k]!);
        const froude = speed / Math.sqrt(g * depth);
        const relief = Math.abs(h[k]! - 0.25 * (h[kl]! + h[kr]! + h[kd]! + h[ku]!));
        acc[a + 1]! += 1;
        acc[a + 2]! += depth;
        acc[a + 3]! += speed;
        acc[a + 4]! += froude;
        acc[a + 5]! += sat((froude - 0.8) / 0.7) * sat(Math.hypot(slopeX, slopeZ) / 0.08);
        acc[a + 6]! += relief;
        acc[a + 7]! += -divergence;
      }
    }

    // The water at the listener: η for the height, (u, w) for the relative speed.
    const li = Math.round(gx);
    const lj = Math.round(gz);
    if (li >= 0 && li < W && lj >= 0 && lj < Z) {
      const k = lj * W + li;
      etaHere = h[k]!;
      if (H + h[k]! - b[k]! > VOICE_WET_DEPTH) {
        waterU = u[k]!;
        waterW = w[k]!;
      }
    }

    // Splashes this step: |η added| · dx² per cell, by side, fading with distance.
    const ops = step.surface;
    for (let s = 0; s + 1 < ops.length; s += 2) {
      const k = ops[s]!;
      if (!(k >= 0 && k < n)) continue;
      const rx = originX + (k % W) * dx - listener.x;
      const rz = originZ + Math.floor(k / W) * dx - listener.z;
      const dist = Math.hypot(rx, rz);
      if (!(dist <= RADIUS)) continue;
      const volume = Math.abs(ops[s + 1]!) * dx * dx * (1 / (1 + dist * 0.2));
      out[rx * rightX + rz * rightZ >= 0 ? 4 : 3]! += volume;
    }
  }

  let cells = 0;
  let wet = 0;
  for (let band = 0; band < VOICE_BANDS; band += 1) {
    const a = band * ACC;
    const count = acc[a]!;
    const wetCount = acc[a + 1]!;
    cells += count;
    wet += wetCount;
    const at = VOICE_FRAME_HEADER + band * VOICE_BAND_STRIDE;
    if (!(wetCount > 0)) continue;
    const inv = 1 / wetCount;
    out[at] = sat(wetCount / count);
    out[at + 1] = clamp(acc[a + 2]! * inv, 0, 100);
    out[at + 2] = clamp(acc[a + 3]! * inv, 0, 100);
    out[at + 3] = clamp(acc[a + 4]! * inv, 0, 100);
    out[at + 4] = sat(acc[a + 5]! * inv);
    out[at + 5] = clamp(acc[a + 6]! * inv, 0, 100);
    out[at + 6] = clamp(acc[a + 7]! * inv, -1000, 1000);
  }

  out[0] = clamp(step.dt, 0, VOICE_FRAME_MAX_DT);
  out[1] = clamp(step.discharge, 0, 1e6);
  out[2] = clamp(step.dischargeRef, 0, 1e6);
  out[3] = clamp(out[3]! + (listener.splashLeft ?? 0), 0, 1e4);
  out[4] = clamp(out[4]! + (listener.splashRight ?? 0), 0, 1e4);
  out[5] = clamp(listener.heightAboveSheet - etaHere, -100, 1000);
  out[6] = cells > 0 ? sat(wet / cells) : 0;
  out[7] = clamp(Math.hypot(listener.vx - waterU, listener.vz - waterW), 0, 1000);
  return out;
}

/** A frame buffer of the right length. */
export function createVoiceFrame(): Float32Array {
  return new Float32Array(VOICE_FRAME_FLOATS);
}
