/**
 * particleBursts.ts — the CPU half of the GPU particle field (#595 A.1).
 *
 * The field (`particleCompute.ts`) is one TSL compute kernel over four
 * `instancedArray` buffers. The CPU never writes those buffers: it describes
 * what to spawn as **bursts**, packed into a small uniform array, and the
 * kernel emits, integrates, collides and kills on the GPU. That keeps the one
 * kernel identical on WebGPU and on three's WebGL2 fallback (transform
 * feedback), where a thread may only write its own slot.
 *
 * This module is three-free and holds everything both sides must agree on:
 *
 * - the per-particle layout (four vec4 planes) and the burst layout;
 * - `ParticleRing` — slot allocation. A burst takes the next `count` slots of a
 *   ring, overwriting the oldest particles when the field is full ("newest
 *   wins", as `components/particlePool.ts`);
 * - `pcgHash` / `particleRandom` — the kernel's random draws, bit for bit (the
 *   draws are `u32 → [0, 1)` with 24 bits, exact in f32 on both sides);
 * - `stepParticleFieldReference` — the kernel, in TypeScript. The unit tests
 *   pin emission semantics against it, and `pnpm test:particle-compute` runs
 *   the real kernel on both node backends and compares the buffers with it.
 *
 * Visual only. Nothing the sim, the forces or a ghost reads comes from here:
 * hosts seed bursts from their own visual stream, never from `ctx.rng`.
 */

/** Floats in one particle plane entry (every plane is a vec4). */
export const PARTICLE_PLANE_STRIDE = 4;

/**
 * The four per-particle planes. `posAge.w < 0` is a dead slot.
 *
 * - posAge:  x, y, z, age (seconds since spawn; −1 = dead)
 * - velLife: vx, vy, vz, maxLife (seconds)
 * - look:    size, rotation (rad), spin (rad/s), bob (m — drawn, not integrated)
 * - phys:    gravity (m/s²), drag (1/s), collide (1 = dies falling through the water plane), 0
 */
export const PARTICLE_PLANES = ['posAge', 'velLife', 'look', 'phys'] as const;
export type ParticlePlane = (typeof PARTICLE_PLANES)[number];

/** vec4s per packed burst. */
export const BURST_VEC4S = 10;
/** Bursts one step emits; more wait for the next step (`ParticleBurstQueue`). */
export const MAX_BURSTS_PER_STEP = 16;
/** Largest field the kernel is built for (slot indices stay exact in f32). */
export const MAX_FIELD_CAPACITY = 1 << 16;
/** Seeds ride the uniform array as floats: kept below 2^24, so exact. */
const SEED_MASK = 0xffffff;
/** `maxLife` of a particle that never ages out (a waterfall chute's). */
export const IMMORTAL_LIFE = 1e9;

const TAU = Math.PI * 2;

type Range = readonly [number, number];
type Vec3 = readonly [number, number, number];

/**
 * What to spawn. Every range is drawn uniformly per particle; a collapsed
 * range (`[v, v]`) is an exact value, so a one-particle burst with no ranges
 * is an exact CPU spawn.
 *
 * Position: `origin + mix(offsetMin, offsetMax, r³) + ring(angle)`.
 * Velocity: `velocity + (cos a · radial · scaleX, up, sin a · radial · scaleZ)`.
 * The angle is drawn in `angle` (`'random'`), or spaced evenly over it by the
 * particle's index in the burst (`'even'` — a splash arc).
 */
export interface ParticleBurst {
  count: number;
  origin: Vec3;
  offsetMin?: Vec3;
  offsetMax?: Vec3;
  /** Radial offset at the emission angle. */
  ring?: Range;
  angleMode?: 'random' | 'even';
  /** Emission angle range in radians, measured from +x towards +z. Default [0, 2π]. */
  angle?: Range;
  radialSpeed?: Range;
  /** Per-axis scale of the radial velocity (a fan wider in x than in z). Default [1, 1]. */
  radialScale?: readonly [number, number];
  upSpeed?: Range;
  /** Added to every particle's velocity. */
  velocity?: Vec3;
  /** Seconds. `IMMORTAL_LIFE` for particles that only a chute recycles. */
  life: Range;
  size: Range;
  rotation?: Range;
  spin?: Range;
  gravity?: number;
  /** Velocity decay rate (1/s): v ·= exp(−drag·dt). */
  drag?: number;
  /** Drawn vertical bob amplitude (m); foam floats, nothing else does. */
  bob?: number;
  /** Die when falling (vy < 0) below the field's water plane. */
  collide?: boolean;
  /**
   * Spawn only where the step's gate passes (`ParticleGateWindow`, a visual
   * water field's spray channel, #595 C B.3): each particle survives its
   * spawn with probability smoothstep(lo, hi, spray) at its texel. Without a
   * gate, or outside its window, a gated particle is dead on arrival.
   */
  gated?: boolean;
}

/** Field-wide step parameters (uniforms). */
export interface ParticleStepParams {
  dt: number;
  /** Seed of this step's chute draws (any u32; reduced like a burst seed). */
  frameSeed: number;
  /** Slots at or above this index are neither emitted into nor integrated. */
  activeLimit: number;
  /** World (field-local) Y of the water plane `collide` particles die at. */
  waterY: number;
  /**
   * A waterfall chute: a particle below y = 0 re-enters at `height` at a fresh
   * x / z inside the `width × depth` footprint, keeping its velocity. Every
   * chute particle also drifts by (`driftX`, `driftZ`) m/s (field-local): the
   * river's velocity at the lip carries the sheet (#595 C, B.1).
   */
  chute: { width: number; height: number; depth: number; driftX?: number; driftZ?: number } | null;
}

/**
 * The window a gated field reads (#595 C B.3): a square of `size`² texels,
 * texel (i, j) centred at origin + (i, j) · cellSize (the visual water
 * field's layout), gated on its spray channel (w) with a smoothstep ramp.
 */
export interface ParticleGateWindow {
  originX: number;
  originZ: number;
  cellSize: number;
  size: number;
  /** Spray (1/s) where spawns start to survive, and where all of them do. */
  lo: number;
  hi: number;
}

/** A gate as the CPU reference reads it: the spray channel, row-major (j · size + i). */
export interface ParticleGateValues extends ParticleGateWindow {
  spray: Float32Array;
}

/** The gate's scalars in f32, as the kernel's uniforms hold them (no division on the GPU). */
export function particleGateUniforms(gate: ParticleGateWindow): {
  originX: number;
  originZ: number;
  invCell: number;
  size: number;
  lo: number;
  invSpan: number;
} {
  return {
    originX: Math.fround(gate.originX),
    originZ: Math.fround(gate.originZ),
    invCell: Math.fround(1 / gate.cellSize),
    size: Math.max(0, Math.floor(gate.size)),
    lo: Math.fround(gate.lo),
    invSpan: Math.fround(1 / Math.max(1e-6, gate.hi - gate.lo)),
  };
}

// ── Random draws ──────────────────────────────────────────────────────────────

/** PCG hash (pcg-random.org, the RXS-M-XS output), as the kernel computes it in u32. */
export function pcgHash(value: number): number {
  const state = (Math.imul(value >>> 0, 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

/** Draw `k` (0–15) of particle `index` under `seed`: [0, 1) with 24 bits, exact in f32. */
export function particleRandom(seed: number, index: number, k: number): number {
  const h = pcgHash((Math.imul(index >>> 0, 16) + k + pcgHash(seed)) >>> 0);
  return (h >>> 8) / 16777216;
}

/** Draw indices. Emission and the chute use separate seeds, so the k overlap is harmless. */
export const DRAW = {
  offsetX: 0,
  offsetY: 1,
  offsetZ: 2,
  angle: 3,
  ring: 4,
  radial: 5,
  up: 6,
  life: 7,
  size: 8,
  rotation: 9,
  spin: 10,
  gate: 11,
  chuteX: 0,
  chuteZ: 1,
} as const;

/** A host's visual-stream draw (0–1) as a burst / frame seed. */
export function burstSeed(unit: number): number {
  return Math.floor(unit * SEED_MASK) & SEED_MASK;
}

// ── Packing ──────────────────────────────────────────────────────────────────

/**
 * Burst `b`'s 40 floats at `out[offset…]`, the layout the kernel reads:
 *
 * | vec4 | x | y | z | w |
 * |---|---|---|---|---|
 * | 0 | origin.x | origin.y | origin.z | count |
 * | 1 | firstSlot | seed | angleMode (1 = even) | collide |
 * | 2 | offsetMin.x | offsetMin.y | offsetMin.z | ringMin |
 * | 3 | offsetMax.x | offsetMax.y | offsetMax.z | ringMax |
 * | 4 | velocity.x | velocity.y | velocity.z | gravity |
 * | 5 | radialMin | radialMax | upMin | upMax |
 * | 6 | lifeMin | lifeMax | sizeMin | sizeMax |
 * | 7 | rotationMin | rotationMax | spinMin | spinMax |
 * | 8 | angleMin | angleMax | radialScaleX | radialScaleZ |
 * | 9 | drag | bob | gated | 0 |
 */
export function packBurst(
  out: Float32Array,
  offset: number,
  burst: ParticleBurst,
  firstSlot: number,
  count: number,
  seed: number,
): void {
  const zero: Vec3 = [0, 0, 0];
  const offMin = burst.offsetMin ?? zero;
  const offMax = burst.offsetMax ?? offMin;
  const ring = burst.ring ?? [0, 0];
  const vel = burst.velocity ?? zero;
  const radial = burst.radialSpeed ?? [0, 0];
  const up = burst.upSpeed ?? [0, 0];
  const rotation = burst.rotation ?? [0, 0];
  const spin = burst.spin ?? [0, 0];
  const angle = burst.angle ?? [0, TAU];
  const scale = burst.radialScale ?? [1, 1];
  const values = [
    burst.origin[0], burst.origin[1], burst.origin[2], count,
    firstSlot, seed & SEED_MASK, burst.angleMode === 'even' ? 1 : 0, burst.collide ? 1 : 0,
    offMin[0], offMin[1], offMin[2], ring[0],
    offMax[0], offMax[1], offMax[2], ring[1],
    vel[0], vel[1], vel[2], burst.gravity ?? 0,
    radial[0], radial[1], up[0], up[1],
    burst.life[0], burst.life[1], burst.size[0], burst.size[1],
    rotation[0], rotation[1], spin[0], spin[1],
    angle[0], angle[1], scale[0], scale[1],
    burst.drag ?? 0, burst.bob ?? 0, burst.gated ? 1 : 0, 0,
  ];
  for (let i = 0; i < values.length; i += 1) out[offset + i] = values[i];
}

// ── Slots ────────────────────────────────────────────────────────────────────

/** Ring slot allocation over a field's `capacity` slots. */
export class ParticleRing {
  readonly capacity: number;
  private cursor = 0;

  constructor(capacity: number) {
    if (!(capacity >= 1 && capacity <= MAX_FIELD_CAPACITY)) {
      throw new Error(`[particleCompute] capacity ${capacity} is outside [1, ${MAX_FIELD_CAPACITY}]`);
    }
    this.capacity = Math.floor(capacity);
  }

  /**
   * The first of `count` consecutive slots (wrapping), clamped to `limit`
   * slots, advancing the ring. `limit` < capacity confines a field to its
   * first `limit` slots (the waterfall's active count).
   */
  take(count: number, limit = this.capacity): { first: number; count: number } {
    const span = Math.max(1, Math.min(this.capacity, Math.floor(limit)));
    const n = Math.max(0, Math.min(Math.floor(count), span));
    if (this.cursor >= span) this.cursor = 0;
    const first = this.cursor;
    this.cursor = (this.cursor + n) % span;
    return { first, count: n };
  }

  reset(): void {
    this.cursor = 0;
  }
}

interface QueuedBurst {
  burst: ParticleBurst;
  seed: number;
}

/**
 * Bursts waiting for the next step. Slots are taken when a burst is packed
 * (not when it is queued), so a burst that waits a step still lands on the
 * newest slots.
 */
export class ParticleBurstQueue {
  /** MAX_BURSTS_PER_STEP × BURST_VEC4S vec4s, rewritten by `pack`. */
  readonly packed = new Float32Array(MAX_BURSTS_PER_STEP * BURST_VEC4S * PARTICLE_PLANE_STRIDE);
  private queue: QueuedBurst[] = [];
  /** Queue cap: a frame that floods the queue drops its oldest bursts. */
  private static readonly MAX_QUEUED = MAX_BURSTS_PER_STEP * 8;

  constructor(private readonly ring: ParticleRing) {}

  get pending(): number {
    return this.queue.length;
  }

  push(burst: ParticleBurst, seed: number): void {
    if (!(burst.count >= 1)) return;
    if (this.queue.length >= ParticleBurstQueue.MAX_QUEUED) this.queue.shift();
    this.queue.push({ burst, seed });
  }

  /** Pack up to MAX_BURSTS_PER_STEP bursts into `packed`; returns how many. */
  pack(limit = this.ring.capacity): number {
    const n = Math.min(this.queue.length, MAX_BURSTS_PER_STEP);
    const floatsPerBurst = BURST_VEC4S * PARTICLE_PLANE_STRIDE;
    for (let b = 0; b < n; b += 1) {
      const { burst, seed } = this.queue[b];
      const slots = this.ring.take(burst.count, limit);
      packBurst(this.packed, b * floatsPerBurst, burst, slots.first, slots.count, seed);
    }
    this.queue.splice(0, n);
    return n;
  }

  clear(): void {
    this.queue.length = 0;
  }
}

// ── Reference kernel ─────────────────────────────────────────────────────────

/** The four planes, `capacity × 4` floats each. */
export type ParticleFieldState = Record<ParticlePlane, Float32Array>;

export function createParticleFieldState(capacity: number): ParticleFieldState {
  const state = {} as ParticleFieldState;
  for (const plane of PARTICLE_PLANES) state[plane] = new Float32Array(capacity * PARTICLE_PLANE_STRIDE);
  // Every slot starts dead.
  for (let i = 0; i < capacity; i += 1) state.posAge[i * 4 + 3] = -1;
  return state;
}

const f = Math.fround;
const mix = (a: number, b: number, t: number) => f(a + f(f(b - a) * t));

/**
 * One kernel step on the CPU, slot for slot what `particleCompute.ts` builds:
 * emit (later bursts win a slot two bursts took), then integrate every live
 * slot below `activeLimit`, then the chute, the water plane and old age.
 * f32 throughout (`Math.fround`); the GPU's sin / cos / exp differ in the last
 * bits, which is what the parity gate's tolerance is for.
 */
export function stepParticleFieldReference(
  state: ParticleFieldState,
  capacity: number,
  bursts: Float32Array,
  burstCount: number,
  params: ParticleStepParams,
  gate: ParticleGateValues | null = null,
): void {
  const { posAge, velLife, look, phys } = state;
  const dt = f(params.dt);
  const frameSeed = params.frameSeed & SEED_MASK;
  const limit = Math.min(capacity, params.activeLimit);
  const stride = BURST_VEC4S * PARTICLE_PLANE_STRIDE;
  const g = gate ? particleGateUniforms(gate) : null;

  for (let i = 0; i < capacity; i += 1) {
    const o = i * 4;
    if (i >= limit) continue;

    for (let b = 0; b < burstCount; b += 1) {
      const count = bursts[b * stride + 3];
      const rel = (i + capacity - bursts[b * stride + 4]) % capacity;
      if (!(rel < count)) continue;
      spawnFromPacked(bursts, b * stride, rel, spawnScratch);
      for (let c = 0; c < 4; c += 1) {
        posAge[o + c] = spawnScratch[c];
        velLife[o + c] = spawnScratch[4 + c];
        look[o + c] = spawnScratch[8 + c];
        phys[o + c] = spawnScratch[12 + c];
      }
      if (bursts[b * stride + 9 * 4 + 2] > 0.5) {
        const keep = gatePasses(g, gate?.spray ?? null, posAge[o], posAge[o + 2], bursts[b * stride + 5], rel);
        if (!keep) posAge[o + 3] = -1;
      }
    }

    if (!(posAge[o + 3] >= 0)) continue;

    // Euler, then gravity and drag on the velocity (particles.cpp's order).
    posAge[o] = f(posAge[o] + f(velLife[o] * dt));
    posAge[o + 1] = f(posAge[o + 1] + f(velLife[o + 1] * dt));
    posAge[o + 2] = f(posAge[o + 2] + f(velLife[o + 2] * dt));
    if (params.chute) {
      posAge[o] = f(posAge[o] + f(f(params.chute.driftX ?? 0) * dt));
      posAge[o + 2] = f(posAge[o + 2] + f(f(params.chute.driftZ ?? 0) * dt));
    }
    const decay = f(Math.exp(f(-f(phys[o + 1] * dt))));
    velLife[o] = f(velLife[o] * decay);
    velLife[o + 1] = f(f(velLife[o + 1] + f(phys[o] * dt)) * decay);
    velLife[o + 2] = f(velLife[o + 2] * decay);
    look[o + 1] = f(look[o + 1] + f(look[o + 2] * dt));
    posAge[o + 3] = f(posAge[o + 3] + dt);

    if (params.chute && posAge[o + 1] < 0) {
      posAge[o] = f(f(particleRandom(frameSeed, i, DRAW.chuteX) - 0.5) * f(params.chute.width));
      posAge[o + 1] = f(params.chute.height);
      posAge[o + 2] = f(f(particleRandom(frameSeed, i, DRAW.chuteZ) - 0.5) * f(params.chute.depth));
    }
    const sank = phys[o + 2] > 0.5 && velLife[o + 1] < 0 && posAge[o + 1] < f(params.waterY);
    if (sank || posAge[o + 3] >= velLife[o + 3]) posAge[o + 3] = -1;
  }
}

/**
 * Whether a gated spawn at (x, z) survives: the nearest texel's spray through
 * the smoothstep ramp, against draw `DRAW.gate` of (burst seed, index).
 */
function gatePasses(
  g: ReturnType<typeof particleGateUniforms> | null,
  spray: Float32Array | null,
  x: number,
  z: number,
  seed: number,
  rel: number,
): boolean {
  if (!g || !spray || g.size < 1) return false;
  const gx = Math.floor(f(f(f(x - g.originX) * g.invCell) + 0.5));
  const gz = Math.floor(f(f(f(z - g.originZ) * g.invCell) + 0.5));
  if (gx < 0 || gz < 0 || gx >= g.size || gz >= g.size) return false;
  const t = Math.min(1, Math.max(0, f(f(spray[gz * g.size + gx] - g.lo) * g.invSpan)));
  const ramp = f(f(t * t) * f(3 - f(2 * t)));
  return particleRandom(seed, rel, DRAW.gate) < ramp;
}

/** One spawned slot: posAge, velLife, look, phys (16 floats). */
const spawnScratch = new Float32Array(16);

/**
 * Particle `rel` of the burst packed at `bursts[base…]`, as the kernel's emit
 * initialises it: `out` gets posAge, velLife, look and phys (16 floats).
 */
function spawnFromPacked(bursts: Float32Array, base: number, rel: number, out: Float32Array): void {
  const B = (v: number, c: number) => bursts[base + v * 4 + c];
  const count = B(0, 3);
  const seed = B(1, 1);
  const r = (k: number) => particleRandom(seed, rel, k);
  const angle = B(1, 2) === 1
    ? mix(B(8, 0), B(8, 1), f(rel / count))
    : mix(B(8, 0), B(8, 1), r(DRAW.angle));
  const ca = f(Math.cos(angle));
  const sa = f(Math.sin(angle));
  const ringR = mix(B(2, 3), B(3, 3), r(DRAW.ring));
  out[0] = f(f(B(0, 0) + mix(B(2, 0), B(3, 0), r(DRAW.offsetX))) + f(ca * ringR));
  out[1] = f(B(0, 1) + mix(B(2, 1), B(3, 1), r(DRAW.offsetY)));
  out[2] = f(f(B(0, 2) + mix(B(2, 2), B(3, 2), r(DRAW.offsetZ))) + f(sa * ringR));
  out[3] = 0;
  const radial = mix(B(5, 0), B(5, 1), r(DRAW.radial));
  out[4] = f(B(4, 0) + f(f(ca * radial) * B(8, 2)));
  out[5] = f(B(4, 1) + mix(B(5, 2), B(5, 3), r(DRAW.up)));
  out[6] = f(B(4, 2) + f(f(sa * radial) * B(8, 3)));
  out[7] = mix(B(6, 0), B(6, 1), r(DRAW.life));
  out[8] = mix(B(6, 2), B(6, 3), r(DRAW.size));
  out[9] = mix(B(7, 0), B(7, 1), r(DRAW.rotation));
  out[10] = mix(B(7, 2), B(7, 3), r(DRAW.spin));
  out[11] = B(9, 1);
  out[12] = B(4, 3);
  out[13] = B(9, 0);
  out[14] = B(1, 3);
  out[15] = 0;
}

/** Where particle `rel` of `burst` under `seed` starts, how fast it goes and how long it lives. */
export interface ParticleSpawn {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
}

const packScratch = new Float32Array(BURST_VEC4S * PARTICLE_PLANE_STRIDE);

/**
 * Particle `rel` (0 ≤ rel < count) of `burst` emitted with `seed`, as the
 * kernel spawns it (the draws are bit-exact; sin / cos may differ in the last
 * bits on a GPU). A host predicts where a drop lands with it — the rain's
 * splash and its ring on the water field land where the drop does.
 */
export function burstParticleSpawn(burst: ParticleBurst, seed: number, rel: number): ParticleSpawn {
  packBurst(packScratch, 0, burst, 0, burst.count, seed);
  spawnFromPacked(packScratch, 0, rel, spawnScratch);
  return {
    x: spawnScratch[0],
    y: spawnScratch[1],
    z: spawnScratch[2],
    vx: spawnScratch[4],
    vy: spawnScratch[5],
    vz: spawnScratch[6],
    life: spawnScratch[7],
  };
}

/** `damp` applied once per 60 Hz frame (VFXParticle's `v *= 0.98`) as a rate. */
export function dragFromPerFrameDamp(damp: number, hz = 60): number {
  return damp > 0 && damp < 1 ? -Math.log(damp) * hz : 0;
}
