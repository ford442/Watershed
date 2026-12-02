import { describe, expect, it } from 'vitest';
import {
  BURST_VEC4S,
  IMMORTAL_LIFE,
  MAX_BURSTS_PER_STEP,
  ParticleBurstQueue,
  ParticleRing,
  burstSeed,
  createParticleFieldState,
  dragFromPerFrameDamp,
  packBurst,
  particleRandom,
  pcgHash,
  stepParticleFieldReference,
  type ParticleBurst,
  type ParticleStepParams,
} from './particleBursts';

/** PCG RXS-M-XS in BigInt — an independent statement of the hash the kernel runs. */
function pcgBig(v: number): number {
  const M = 0xffffffffn;
  const state = (BigInt(v >>> 0) * 747796405n + 2891336453n) & M;
  const word = (((state >> ((state >> 28n) + 4n)) ^ state) * 277803737n) & M;
  return Number(((word >> 22n) ^ word) & M);
}

const STEP: ParticleStepParams = { dt: 1 / 60, frameSeed: 1, activeLimit: 1 << 16, waterY: -1e9, chute: null };

function field(capacity: number, bursts: ParticleBurst[], seeds = bursts.map((_, i) => i + 1)) {
  const ring = new ParticleRing(capacity);
  const queue = new ParticleBurstQueue(ring);
  const state = createParticleFieldState(capacity);
  bursts.forEach((b, i) => queue.push(b, seeds[i]));
  const step = (params: Partial<ParticleStepParams> = {}) => {
    const p = { ...STEP, ...params };
    const n = queue.pack(Math.min(capacity, p.activeLimit));
    stepParticleFieldReference(state, capacity, queue.packed, n, p);
    return n;
  };
  return { ring, queue, state, step };
}

const alive = (state: ReturnType<typeof createParticleFieldState>, slot: number) => state.posAge[slot * 4 + 3] >= 0;

describe('pcgHash / particleRandom', () => {
  it('is the PCG RXS-M-XS hash in u32', () => {
    for (const v of [0, 1, 2, 12345, 0x7fffffff, 0xffffffff, 2891336453]) {
      expect(pcgHash(v)).toBe(pcgBig(v));
    }
  });

  it('draws [0, 1) with 24 bits, keyed on seed, index and draw', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 64; i += 1) {
      for (let k = 0; k < 16; k += 1) {
        const r = particleRandom(99, i, k);
        expect(r).toBeGreaterThanOrEqual(0);
        expect(r).toBeLessThan(1);
        expect(Number.isInteger(r * 16777216)).toBe(true);
        seen.add(r);
      }
    }
    expect(seen.size).toBeGreaterThan(1000);
    expect(particleRandom(1, 3, 4)).not.toBe(particleRandom(2, 3, 4));
  });

  it('burstSeed stays exact as an f32 uniform', () => {
    for (const u of [0, 0.25, 0.999999]) {
      const s = burstSeed(u);
      expect(s).toBeLessThan(1 << 24);
      expect(Math.fround(s)).toBe(s);
    }
  });
});

describe('ParticleRing', () => {
  it('hands out consecutive slots and wraps', () => {
    const ring = new ParticleRing(10);
    expect(ring.take(4)).toEqual({ first: 0, count: 4 });
    expect(ring.take(4)).toEqual({ first: 4, count: 4 });
    expect(ring.take(4)).toEqual({ first: 8, count: 4 });
    expect(ring.take(1)).toEqual({ first: 2, count: 1 });
  });

  it('never takes more than the span, and confines a limited field', () => {
    const ring = new ParticleRing(10);
    expect(ring.take(25)).toEqual({ first: 0, count: 10 });
    expect(ring.take(3, 4)).toEqual({ first: 0, count: 3 });
    expect(ring.take(3, 4)).toEqual({ first: 3, count: 3 });
    expect(ring.take(0)).toEqual({ first: 2, count: 0 });
  });

  it('rejects a capacity the kernel is not built for', () => {
    expect(() => new ParticleRing(0)).toThrow();
    expect(() => new ParticleRing((1 << 16) + 1)).toThrow();
  });
});

describe('ParticleBurstQueue', () => {
  const burst: ParticleBurst = { count: 3, origin: [1, 2, 3], life: [1, 1], size: [1, 1] };

  it('packs at most MAX_BURSTS_PER_STEP a step and keeps the rest in order', () => {
    const queue = new ParticleBurstQueue(new ParticleRing(1000));
    for (let i = 0; i < MAX_BURSTS_PER_STEP + 5; i += 1) queue.push({ ...burst, origin: [i, 0, 0] }, i);
    expect(queue.pack()).toBe(MAX_BURSTS_PER_STEP);
    expect(queue.pending).toBe(5);
    expect(queue.pack()).toBe(5);
    // The 17th burst is first in the second step, on the slots after the first 16.
    expect(queue.packed[0]).toBe(MAX_BURSTS_PER_STEP);
    expect(queue.packed[4]).toBe(MAX_BURSTS_PER_STEP * 3);
  });

  it('drops empty bursts', () => {
    const queue = new ParticleBurstQueue(new ParticleRing(10));
    queue.push({ ...burst, count: 0 }, 1);
    expect(queue.pending).toBe(0);
  });
});

describe('packBurst', () => {
  it('writes the documented layout', () => {
    const out = new Float32Array(BURST_VEC4S * 4);
    packBurst(
      out,
      0,
      {
        count: 7,
        origin: [1, 2, 3],
        offsetMin: [-1, -2, -3],
        offsetMax: [4, 5, 6],
        ring: [0.3, 0.8],
        angleMode: 'even',
        angle: [0.1, 0.2],
        radialSpeed: [2, 5],
        radialScale: [1.5, 0.3],
        upSpeed: [3, 4],
        velocity: [7, 8, 9],
        life: [0.5, 1],
        size: [0.25, 0.75],
        rotation: [0, 1],
        spin: [-2, 2],
        gravity: -9.8,
        drag: 1.2,
        bob: 0.05,
        collide: true,
      },
      11,
      6,
      0x1234567,
    );
    expect(Array.from(out)).toEqual(
      [
        1, 2, 3, 6, 11, 0x234567, 1, 1, -1, -2, -3, 0.3, 4, 5, 6, 0.8, 7, 8, 9, -9.8, 2, 5, 3, 4, 0.5, 1, 0.25, 0.75,
        0, 1, -2, 2, 0.1, 0.2, 1.5, 0.3, 1.2, 0.05, 0, 0,
      ].map(Math.fround),
    );
  });
});

describe('stepParticleFieldReference', () => {
  it('spawns an even arc at the origin and integrates it the same step', () => {
    const { state, step } = field(16, [
      { count: 4, origin: [0, 0, 0], angleMode: 'even', radialSpeed: [2, 2], upSpeed: [3, 3], life: [1, 1], size: [1, 1] },
    ]);
    step({ dt: 0.1 });
    const dirs = [0, 1, 2, 3].map((i) => [state.velLife[i * 4], state.velLife[i * 4 + 2]]);
    expect(dirs[0][0]).toBeCloseTo(2, 5);
    expect(dirs[1][1]).toBeCloseTo(2, 5);
    expect(dirs[2][0]).toBeCloseTo(-2, 5);
    expect(dirs[3][1]).toBeCloseTo(-2, 5);
    expect(state.posAge[1]).toBeCloseTo(0.3, 5);
    expect(state.posAge[3]).toBeCloseTo(0.1, 6);
    expect(alive(state, 4)).toBe(false);
  });

  it('applies gravity and drag after the Euler step', () => {
    const { state, step } = field(4, [
      { count: 1, origin: [0, 0, 0], velocity: [1, 0, 0], life: [9, 9], size: [1, 1], gravity: -10, drag: 2 },
    ]);
    step({ dt: 0.5 });
    expect(state.posAge[0]).toBeCloseTo(0.5, 6);
    expect(state.velLife[0]).toBeCloseTo(Math.exp(-1), 6);
    expect(state.velLife[1]).toBeCloseTo(-5 * Math.exp(-1), 5);
  });

  it('kills a colliding particle falling through the water plane, not one rising through it', () => {
    const { state, step } = field(4, [
      { count: 1, origin: [0, 1, 0], upSpeed: [1, 1], life: [9, 9], size: [1, 1], gravity: -20, collide: true },
      { count: 1, origin: [0, -1, 0], upSpeed: [1, 1], life: [9, 9], size: [1, 1], collide: true },
    ]);
    step({ waterY: 0, dt: 0.05 });
    expect(alive(state, 0)).toBe(true);
    expect(alive(state, 1)).toBe(true);
    for (let i = 0; i < 20; i += 1) step({ waterY: 0, dt: 0.05 });
    expect(alive(state, 0)).toBe(false);
    expect(alive(state, 1)).toBe(true);
  });

  it('kills at old age', () => {
    const { state, step } = field(4, [{ count: 2, origin: [0, 0, 0], life: [0.2, 0.2], size: [1, 1] }]);
    step({ dt: 0.1 });
    expect(alive(state, 0)).toBe(true);
    step({ dt: 0.1 });
    expect(alive(state, 0)).toBe(false);
    expect(alive(state, 1)).toBe(false);
  });

  it('recycles a chute particle at the top, keeping its velocity', () => {
    const { state, step } = field(8, [
      { count: 8, origin: [0, 0.05, 0], upSpeed: [-6, -6], life: [IMMORTAL_LIFE, IMMORTAL_LIFE], size: [1, 1] },
    ]);
    step({ chute: { width: 10, height: 25, depth: 4 }, dt: 0.05 });
    for (let i = 0; i < 8; i += 1) {
      expect(state.posAge[i * 4 + 1]).toBe(25);
      expect(Math.abs(state.posAge[i * 4])).toBeLessThanOrEqual(5);
      expect(Math.abs(state.posAge[i * 4 + 2])).toBeLessThanOrEqual(2);
      expect(state.velLife[i * 4 + 1]).toBe(-6);
      expect(alive(state, i)).toBe(true);
    }
  });

  it('freezes slots at or above the active limit', () => {
    const { state, step } = field(8, [{ count: 8, origin: [0, 0, 0], upSpeed: [1, 1], life: [9, 9], size: [1, 1] }]);
    step();
    const frozen = state.posAge[6 * 4 + 1];
    step({ activeLimit: 4 });
    expect(state.posAge[6 * 4 + 1]).toBe(frozen);
    expect(state.posAge[2 * 4 + 1]).toBeGreaterThan(frozen);
  });

  it('lets the later of two bursts win a shared slot', () => {
    const { state, step } = field(4, [
      { count: 4, origin: [1, 0, 0], life: [9, 9], size: [1, 1] },
      { count: 2, origin: [2, 0, 0], life: [9, 9], size: [1, 1] },
    ]);
    step({ dt: 0 });
    // The ring wrapped: the second burst took slots 0–1 back.
    expect(state.posAge[0]).toBe(2);
    expect(state.posAge[4]).toBe(2);
    expect(state.posAge[8]).toBe(1);
  });

  it('is reproducible from the burst seed alone', () => {
    const b: ParticleBurst = { count: 8, origin: [0, 0, 0], offsetMin: [-1, -1, -1], offsetMax: [1, 1, 1], life: [1, 2], size: [1, 2] };
    const a = field(8, [b], [42]);
    const c = field(8, [b], [42]);
    const d = field(8, [b], [43]);
    a.step();
    c.step();
    d.step();
    expect(Array.from(a.state.posAge)).toEqual(Array.from(c.state.posAge));
    expect(Array.from(a.state.posAge)).not.toEqual(Array.from(d.state.posAge));
  });
});

describe('dragFromPerFrameDamp', () => {
  it('turns a per-frame damp into the rate that matches it at 60 Hz', () => {
    const drag = dragFromPerFrameDamp(0.98);
    expect(Math.exp(-drag / 60)).toBeCloseTo(0.98, 10);
    expect(dragFromPerFrameDamp(1)).toBe(0);
  });
});
