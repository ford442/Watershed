/**
 * particleCompute.ts — particles that live and die on the GPU (#595 A.1, #576 F).
 *
 * One TSL compute kernel over four `instancedArray` planes (layout in
 * `particleBursts.ts`), one thread per slot:
 *
 *   1. emit — the step's bursts (a uniform array) each own a run of ring slots;
 *      a thread inside a run initialises its particle from PCG draws keyed on
 *      (burst seed, index in burst), so no buffer is ever written from the CPU;
 *   2. integrate — Euler, then gravity and an exponential drag on the velocity;
 *   3. collide — a `collide` particle falling through the water plane dies;
 *      a waterfall chute re-enters a particle that fell out of its bottom;
 *   4. die — age past `maxLife`.
 *
 * Every thread reads and writes only its own slot, so the same kernel runs on
 * native WebGPU and on three's WebGL2 node backend (transform feedback: one
 * output per plane, four planes = the ES 3.0 minimum of separate attributes).
 *
 * Draws read the planes as instanced attributes (`toAttribute()`), so a field
 * is one dispatch plus one draw, whatever its particle count. Hosts reach this
 * module through the node-material cache (`materials/nodeMaterials.ts`): it
 * imports `three/webgpu`, which must stay out of the GLSL entry chunk.
 *
 * Visual only: nothing here feeds the sim, the forces or a ghost.
 */
import * as THREE from 'three';
import type { ComputeNode, Node, StorageBufferNode, UniformArrayNode, UniformNode } from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  cos,
  exp,
  float,
  instanceIndex,
  instancedArray,
  mix,
  sin,
  uint,
  uniform,
  uniformArray,
  vec3,
  vec4,
} from 'three/tsl';
import {
  BURST_VEC4S,
  DRAW,
  MAX_BURSTS_PER_STEP,
  ParticleBurstQueue,
  ParticleRing,
  type ParticleBurst,
  type ParticleStepParams,
} from './particleBursts';

/** What `step` needs from the renderer: three's node renderer on either backend. */
export interface ComputeCapableRenderer {
  compute(node: ComputeNode | ComputeNode[]): unknown;
}

/** The planes' nodes, for draw materials (`particleDraw.ts`) and readback. */
export interface ParticleFieldPlanes {
  readonly posAge: StorageBufferNode<'vec4'>;
  readonly velLife: StorageBufferNode<'vec4'>;
  readonly look: StorageBufferNode<'vec4'>;
  readonly phys: StorageBufferNode<'vec4'>;
}

export interface ParticleField extends ParticleFieldPlanes {
  readonly capacity: number;
  readonly kernel: ComputeNode;
  /** Bursts waiting for a step. */
  readonly pending: number;
  /** Queue a burst; its slots are taken when the next step packs it. */
  emit(burst: ParticleBurst, seed: number): void;
  /**
   * Pack up to MAX_BURSTS_PER_STEP queued bursts, write the uniforms and
   * dispatch the kernel. `params.activeLimit` defaults to the capacity.
   */
  step(renderer: ComputeCapableRenderer, params: Partial<ParticleStepParams> & { dt: number }): void;
  /** Drop queued bursts and restart the ring (the particles already live keep living). */
  clearQueue(): void;
  dispose(): void;
}

/** dt above this is a stall (a tab switch, a long mount), not motion. */
const MAX_STEP_DT = 0.1;

type UintNode = Node<'uint'>;

/** PCG (pcg-random.org) in u32 — `pcgHash` in particleBursts.ts, op for op. */
const pcg = (value: UintNode): UintNode => {
  const state = value.mul(uint(747796405)).add(uint(2891336453)).toVar();
  const word = state.shiftRight(state.shiftRight(uint(28)).add(uint(4))).bitXor(state).mul(uint(277803737)).toVar();
  return word.shiftRight(uint(22)).bitXor(word);
};

/** `particleRandom(seed, index, k)` with `pcg(seed)` hoisted: [0, 1), 24 bits. */
const draw = (seedHash: UintNode, index: UintNode, k: number): Node<'float'> =>
  float(pcg(index.mul(uint(16)).add(uint(k)).add(seedHash)).shiftRight(uint(8))).mul(1 / 16777216);

interface KernelUniforms {
  dt: UniformNode<'float', number>;
  frameSeed: UniformNode<'uint', number>;
  burstCount: UniformNode<'uint', number>;
  activeLimit: UniformNode<'uint', number>;
  waterY: UniformNode<'float', number>;
  /** (enabled, width, height, depth) */
  chute: UniformNode<'vec4', THREE.Vector4>;
}

function buildKernel(
  planes: ParticleFieldPlanes,
  bursts: UniformArrayNode<'vec4'>,
  u: KernelUniforms,
  capacity: number,
): ComputeNode {
  const capacityU = uint(capacity);
  return Fn(() => {
    const i = instanceIndex;
    const posAge = vec4(planes.posAge.element(i)).toVar();
    const velLife = vec4(planes.velLife.element(i)).toVar();
    const look = vec4(planes.look.element(i)).toVar();
    const phys = vec4(planes.phys.element(i)).toVar();

    If(i.lessThan(u.activeLimit), () => {
      // 1. Emit: later bursts win a slot two of them took.
      Loop({ start: uint(0), end: u.burstCount, type: 'uint', condition: '<' }, ({ i: b }) => {
        const base = b.mul(uint(BURST_VEC4S));
        const at = (v: number) => bursts.element(base.add(uint(v)));
        const v0 = at(0);
        const v1 = at(1);
        const rel = i.add(capacityU).sub(uint(v1.x)).mod(capacityU);
        If(float(rel).lessThan(v0.w), () => {
          const seedHash = pcg(uint(v1.y)).toVar();
          const r = (k: number) => draw(seedHash, rel, k);
          const v2 = at(2);
          const v3 = at(3);
          const v4 = at(4);
          const v5 = at(5);
          const v6 = at(6);
          const v7 = at(7);
          const v8 = at(8);
          const v9 = at(9);
          const t = v1.z.greaterThan(0.5).select(float(rel).div(v0.w), r(DRAW.angle));
          const angle = mix(v8.x, v8.y, t).toVar();
          const ca = cos(angle).toVar();
          const sa = sin(angle).toVar();
          const ringR = mix(v2.w, v3.w, r(DRAW.ring));
          const offset = vec3(
            mix(v2.x, v3.x, r(DRAW.offsetX)),
            mix(v2.y, v3.y, r(DRAW.offsetY)),
            mix(v2.z, v3.z, r(DRAW.offsetZ)),
          );
          const radial = mix(v5.x, v5.y, r(DRAW.radial));
          posAge.assign(vec4(v0.xyz.add(offset).add(vec3(ca.mul(ringR), 0, sa.mul(ringR))), 0));
          velLife.assign(
            vec4(
              v4.x.add(ca.mul(radial).mul(v8.z)),
              v4.y.add(mix(v5.z, v5.w, r(DRAW.up))),
              v4.z.add(sa.mul(radial).mul(v8.w)),
              mix(v6.x, v6.y, r(DRAW.life)),
            ),
          );
          look.assign(
            vec4(
              mix(v6.z, v6.w, r(DRAW.size)),
              mix(v7.x, v7.y, r(DRAW.rotation)),
              mix(v7.z, v7.w, r(DRAW.spin)),
              v9.y,
            ),
          );
          phys.assign(vec4(v4.w, v9.x, v1.w, 0));
        });
      });

      // 2–4. Integrate, collide, die.
      If(posAge.w.greaterThanEqual(0), () => {
        const dt = u.dt;
        posAge.assign(vec4(posAge.xyz.add(velLife.xyz.mul(dt)), posAge.w.add(dt)));
        const decay = exp(phys.y.mul(dt).negate());
        velLife.assign(
          vec4(
            velLife.x.mul(decay),
            velLife.y.add(phys.x.mul(dt)).mul(decay),
            velLife.z.mul(decay),
            velLife.w,
          ),
        );
        look.y.assign(look.y.add(look.z.mul(dt)));

        If(u.chute.x.greaterThan(0.5).and(posAge.y.lessThan(0)), () => {
          const frameHash = pcg(u.frameSeed).toVar();
          posAge.x.assign(draw(frameHash, i, DRAW.chuteX).sub(0.5).mul(u.chute.y));
          posAge.y.assign(u.chute.z);
          posAge.z.assign(draw(frameHash, i, DRAW.chuteZ).sub(0.5).mul(u.chute.w));
        });

        const sank = phys.z.greaterThan(0.5).and(velLife.y.lessThan(0)).and(posAge.y.lessThan(u.waterY));
        If(sank.or(posAge.w.greaterThanEqual(velLife.w)), () => {
          posAge.w.assign(-1);
        });
      });
    });

    // Every plane is written by every thread: on WebGL2 each one is a
    // transform-feedback output, and an unwritten output is zeroed.
    planes.posAge.element(i).assign(posAge);
    planes.velLife.element(i).assign(velLife);
    planes.look.element(i).assign(look);
    planes.phys.element(i).assign(phys);
  })().compute(capacity);
}

/** A field of `capacity` particles, all dead until a burst spawns them. */
export function createParticleField(capacity: number): ParticleField {
  const ring = new ParticleRing(capacity);
  const queue = new ParticleBurstQueue(ring);
  const cap = ring.capacity;

  const planes: ParticleFieldPlanes = {
    posAge: instancedArray(deadSlots(cap), 'vec4'),
    velLife: instancedArray(cap, 'vec4'),
    look: instancedArray(cap, 'vec4'),
    phys: instancedArray(cap, 'vec4'),
  };

  const burstVectors = Array.from({ length: MAX_BURSTS_PER_STEP * BURST_VEC4S }, () => new THREE.Vector4());
  const bursts = uniformArray(burstVectors, 'vec4') as UniformArrayNode<'vec4'>;
  const u: KernelUniforms = {
    dt: uniform(0),
    frameSeed: uniform(0, 'uint'),
    burstCount: uniform(0, 'uint'),
    activeLimit: uniform(cap, 'uint'),
    waterY: uniform(0),
    chute: uniform(new THREE.Vector4()),
  };
  const kernel = buildKernel(planes, bursts, u, cap);

  return {
    ...planes,
    capacity: cap,
    kernel,
    get pending() {
      return queue.pending;
    },
    emit(burst, seed) {
      queue.push(burst, seed);
    },
    step(renderer, params) {
      const limit = Math.max(0, Math.min(cap, Math.floor(params.activeLimit ?? cap)));
      const count = queue.pack(Math.max(1, limit));
      const packed = queue.packed;
      for (let v = 0; v < count * BURST_VEC4S; v += 1) {
        burstVectors[v].fromArray(packed, v * 4);
      }
      u.dt.value = Math.max(0, Math.min(MAX_STEP_DT, params.dt));
      u.frameSeed.value = (params.frameSeed ?? 0) & 0xffffff;
      u.burstCount.value = count;
      u.activeLimit.value = limit;
      u.waterY.value = params.waterY ?? -1e9;
      const chute = params.chute;
      u.chute.value.set(chute ? 1 : 0, chute?.width ?? 0, chute?.height ?? 0, chute?.depth ?? 0);
      renderer.compute(kernel);
    },
    clearQueue() {
      queue.clear();
      ring.reset();
    },
    dispose() {
      queue.clear();
      kernel.dispose();
    },
  };
}

/** The initial posAge plane: every slot dead (w = −1). */
function deadSlots(capacity: number): Float32Array {
  const data = new Float32Array(capacity * 4);
  for (let i = 0; i < capacity; i += 1) data[i * 4 + 3] = -1;
  return data;
}
