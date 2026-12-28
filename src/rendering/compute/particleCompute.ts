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
 *      a waterfall chute drifts with the river at its lip and re-enters a
 *      particle that fell out of its bottom;
 *   4. die — age past `maxLife`.
 *
 * A gated field (`createParticleField(n, { gated: true })`, #595 C B.3) also
 * reads a texture at emit: a `gated` burst's particle survives its spawn with
 * probability smoothstep(lo, hi, spray) at its texel of the visual water
 * field, so wall spray and mist appear only where the surface diverges.
 *
 * Every thread reads and writes only its own slot, so the same kernel runs on
 * native WebGPU and on three's WebGL2 node backend (transform feedback: one
 * output per plane, four planes = the ES 3.0 minimum of separate attributes).
 *
 * Draws read the planes as instanced attributes (`toAttribute()`), so a field
 * is one dispatch plus one draw, whatever its particle count. Hosts reach this
 * module through the node-material cache (`materials/nodeMaterials.ts`): it
 * imports `three/webgpu`, which must stay out of the entry chunk.
 *
 * Visual only: nothing here feeds the sim, the forces or a ghost.
 */
import * as THREE from 'three';
import type { ComputeNode, Node, StorageBufferNode, TextureNode, UniformArrayNode, UniformNode } from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  clamp,
  cos,
  exp,
  float,
  floor,
  instanceIndex,
  instancedArray,
  int,
  ivec2,
  max,
  mix,
  sin,
  texture,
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
  particleGateUniforms,
  type ParticleBurst,
  type ParticleGateWindow,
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

/** A gated field's gate for one step: the window and the texture whose w channel it reads. */
export interface ParticleGateTexture extends ParticleGateWindow {
  texture: THREE.Texture;
}

export interface ParticleFieldOptions {
  /** Build the emit gate (#595 C B.3); only then do `gated` bursts ever survive. */
  gated?: boolean;
}

export type ParticleFieldStepParams = Partial<ParticleStepParams> & {
  dt: number;
  /** A gated field's gate this step; null / absent kills every gated spawn. */
  gate?: ParticleGateTexture | null;
};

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
  step(renderer: ComputeCapableRenderer, params: ParticleFieldStepParams): void;
  /** Drop queued bursts and restart the ring (the particles already live keep living). */
  clearQueue(): void;
  /** Kill every particle too: a field that was parked (a preset change) comes back empty. */
  reset(): void;
  dispose(): void;
}

/** dt above this is a stall (a tab switch, a long mount), not motion. */
const MAX_STEP_DT = 0.1;

type UintNode = Node<'uint'>;

/** PCG (pcg-random.org) in u32 — `pcgHash` in particleBursts.ts, op for op. Also the water field's chop hash. */
export const pcg = (value: UintNode): UintNode => {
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
  /** 1 on the step after `reset()`: every slot dies before anything is emitted. */
  wipe: UniformNode<'uint', number>;
  activeLimit: UniformNode<'uint', number>;
  waterY: UniformNode<'float', number>;
  /** (enabled, width, height, depth) */
  chute: UniformNode<'vec4', THREE.Vector4>;
  /** The chute's drift (x, z) in m/s: the river's velocity at the lip. */
  chuteDrift: UniformNode<'vec2', THREE.Vector2>;
}

/** A gated kernel's gate: the texture and (originX, originZ, 1 / cell, size), (lo, 1 / (hi − lo), 0, 0). */
interface GateNodes {
  map: TextureNode;
  window: UniformNode<'vec4', THREE.Vector4>;
  ramp: UniformNode<'vec4', THREE.Vector4>;
}

/** 2×2 of zero spray: what a gated kernel binds before its first gate. */
function emptyGateTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint16Array(16), 2, 2, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.needsUpdate = true;
  return tex;
}

/** `clamp` on int nodes (the typings only take floats). */
const clampInt = clamp as unknown as (value: Node<'int'>, lo: Node<'int'>, hi: Node<'int'>) => Node<'int'>;

function buildKernel(
  planes: ParticleFieldPlanes,
  bursts: UniformArrayNode<'vec4'>,
  u: KernelUniforms,
  capacity: number,
  gate: GateNodes | null,
): ComputeNode {
  const capacityU = uint(capacity);
  return Fn(() => {
    const i = instanceIndex;
    const posAge = vec4(planes.posAge.element(i)).toVar();
    const velLife = vec4(planes.velLife.element(i)).toVar();
    const look = vec4(planes.look.element(i)).toVar();
    const phys = vec4(planes.phys.element(i)).toVar();
    If(u.wipe.greaterThan(uint(0)), () => {
      posAge.w.assign(-1);
    });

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
          if (gate) {
            // `gatePasses` in particleBursts.ts, op for op.
            If(v9.z.greaterThan(0.5), () => {
              const w = gate.window;
              const gx = floor(posAge.x.sub(w.x).mul(w.z).add(0.5));
              const gz = floor(posAge.z.sub(w.y).mul(w.z).add(0.5));
              const inside = gx
                .greaterThanEqual(0)
                .and(gz.greaterThanEqual(0))
                .and(gx.lessThan(w.w))
                .and(gz.lessThan(w.w));
              const last = int(max(w.w.sub(1), float(0)));
              const texel = ivec2(clampInt(int(gx), int(0), last), clampInt(int(gz), int(0), last));
              const t = clamp(gate.map.load(texel).w.sub(gate.ramp.x).mul(gate.ramp.y), 0, 1);
              const ramp = t.mul(t).mul(float(3).sub(t.mul(2)));
              If(inside.not().or(r(DRAW.gate).greaterThanEqual(ramp)), () => {
                posAge.w.assign(-1);
              });
            });
          }
        });
      });

      // 2–4. Integrate, collide, die.
      If(posAge.w.greaterThanEqual(0), () => {
        const dt = u.dt;
        posAge.assign(vec4(posAge.xyz.add(velLife.xyz.mul(dt)), posAge.w.add(dt)));
        If(u.chute.x.greaterThan(0.5), () => {
          posAge.x.assign(posAge.x.add(u.chuteDrift.x.mul(dt)));
          posAge.z.assign(posAge.z.add(u.chuteDrift.y.mul(dt)));
        });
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
export function createParticleField(capacity: number, options: ParticleFieldOptions = {}): ParticleField {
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
    wipe: uniform(0, 'uint'),
    activeLimit: uniform(cap, 'uint'),
    waterY: uniform(0),
    chute: uniform(new THREE.Vector4()),
    chuteDrift: uniform(new THREE.Vector2()),
  };
  const placeholder = options.gated ? emptyGateTexture() : null;
  const gate: GateNodes | null = placeholder
    ? { map: texture(placeholder), window: uniform(new THREE.Vector4()), ramp: uniform(new THREE.Vector4()) }
    : null;
  const kernel = buildKernel(planes, bursts, u, cap, gate);

  let wipe = false;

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
      u.wipe.value = wipe ? 1 : 0;
      wipe = false;
      u.activeLimit.value = limit;
      u.waterY.value = params.waterY ?? -1e9;
      const chute = params.chute;
      u.chute.value.set(chute ? 1 : 0, chute?.width ?? 0, chute?.height ?? 0, chute?.depth ?? 0);
      u.chuteDrift.value.set(chute?.driftX ?? 0, chute?.driftZ ?? 0);
      if (gate && placeholder) {
        const g = params.gate ? particleGateUniforms(params.gate) : null;
        gate.map.value = params.gate?.texture ?? placeholder;
        // size 0: every gated spawn is outside the window.
        gate.window.value.set(g?.originX ?? 0, g?.originZ ?? 0, g?.invCell ?? 1, g?.size ?? 0);
        gate.ramp.value.set(g?.lo ?? 0, g?.invSpan ?? 1, 0, 0);
      }
      renderer.compute(kernel);
    },
    clearQueue() {
      queue.clear();
      ring.reset();
    },
    reset() {
      this.clearQueue();
      // By the kernel, not by re-uploading the buffer: three's WebGL2 compute reads it as a
      // vertex attribute and never looks at its version.
      wipe = true;
    },
    dispose() {
      queue.clear();
      kernel.dispose();
      placeholder?.dispose();
    },
  };
}

/** The initial posAge plane: every slot dead (w = −1). */
function deadSlots(capacity: number): Float32Array {
  const data = new Float32Array(capacity * 4);
  for (let i = 0; i < capacity; i += 1) data[i * 4 + 3] = -1;
  return data;
}
