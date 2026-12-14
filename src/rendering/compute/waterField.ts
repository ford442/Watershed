/**
 * waterField.ts — the visual water field on the GPU (#595 C).
 *
 * One TSL cell step (`buildCellStep`), the op-for-op twin of
 * `stepWaterFieldReference` in `waterFieldReference.ts` (`waterFieldCore.ts`
 * documents the state and the step), run by one of two drivers:
 *
 * - `compute` (native WebGPU) — a compute kernel per ping-pong direction:
 *   one thread per cell, loading the previous storage texture and storing
 *   into the other with `textureStore`;
 * - `fragment` (the WebGL2 backend, and any node renderer) — a full-screen
 *   quad per direction, rendering into the other of two RGBA16F render targets.
 *
 * Both read their neighbours with texel loads (`texelFetch` / `textureLoad`),
 * never the sampler, so the two drivers and the CPU twin compute the same
 * numbers on both backends. The water material samples `texture` (the last
 * written) with linear filtering.
 *
 * Forcing is the `sweFlowMap` DataTexture the water already samples — no
 * readback, and nothing here is ever read back into the sim: the field is
 * a pure function of the SWE frames it is stepped with. `read` exists for the
 * parity gate (`pnpm test:particle-compute`).
 *
 * Lazy, like the particle kernel: it imports `three/webgpu` and rides the
 * node-material chunk (`materials/nodeMaterials.ts`).
 */
import * as THREE from 'three';
import { NodeMaterial, QuadMesh, StorageTexture } from 'three/webgpu';
import type { ComputeNode, Node, StorageBufferNode, TextureNode, UniformArrayNode, UniformNode } from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  abs,
  clamp,
  float,
  floor,
  instanceIndex,
  instancedArray,
  int,
  ivec2,
  max,
  min,
  screenCoordinate,
  texture,
  textureStore,
  uint,
  uniform,
  uniformArray,
  uvec2,
  vec4,
} from 'three/tsl';
import { pcg, type ComputeCapableRenderer } from './particleCompute';
import {
  FIELD_CELL_OFFSET,
  FIELD_SPRAY_MAX,
  IMPULSE_STRIDE,
  MAX_FIELD_IMPULSES,
  waterFieldUniformValues,
  type WaterFieldDriver,
  type WaterFieldStepInput,
  type WaterFieldUniformValues,
} from './waterFieldCore';

type FloatNode = Node<'float'>;
type IntNode = Node<'int'>;
type UintNode = Node<'uint'>;
type Vec4Node = Node<'vec4'>;
type FU = UniformNode<'float', number>;
type IU = UniformNode<'int', number>;
type UU = UniformNode<'uint', number>;

/** The node renderer, for both drivers and the read-back. */
export interface WaterFieldRenderer extends ComputeCapableRenderer {
  getRenderTarget(): THREE.RenderTarget | null;
  setRenderTarget(target: THREE.RenderTarget | null): void;
  getArrayBufferAsync(attribute: THREE.BufferAttribute): Promise<ArrayBuffer>;
}

export interface WaterField {
  readonly size: number;
  readonly driver: WaterFieldDriver;
  /** The last state written: sample it (RGBA16F, linear) for h / foam / spray. */
  readonly texture: THREE.Texture;
  /** Steps taken since creation. */
  readonly steps: number;
  /**
   * One step forced by `sweTexture` (the SWE frame's `sweFlowMap`; null when
   * `input.swe` is null). `input.swe.data` is the reference's: the GPU loads the texture.
   */
  step(renderer: WaterFieldRenderer, input: WaterFieldStepInput, sweTexture: THREE.Texture | null): void;
  /** The current state, size × size × 4 floats, row j = world z (parity gate / debug). */
  read(renderer: WaterFieldRenderer): Promise<Float32Array>;
  dispose(): void;
}

// ── Uniforms ─────────────────────────────────────────────────────────────────

type ScalarKey = Exclude<keyof WaterFieldUniformValues, 'size' | 'cellBaseX' | 'cellBaseZ' | 'step' | 'shiftX' | 'shiftZ' | 'sweWidth' | 'sweHeight' | 'impulseCount'>;

interface FieldUniforms {
  f: Record<ScalarKey, FU>;
  cellBaseX: UU;
  cellBaseZ: UU;
  step: UU;
  impulseCount: UU;
  shiftX: IU;
  shiftZ: IU;
  sweWidth: IU;
  sweHeight: IU;
}

const SCALAR_KEYS: readonly ScalarKey[] = [
  'dx', 'invDx', 'dt', 'invDt', 'dtInvDx', 'damp', 'courant2', 'invSponge', 'spongeMin', 'chopStep',
  'chopLo2', 'chopInvRange2', 'chopDiv', 'invWaveDepth', 'foamDecay', 'foamBankStep', 'foamJumpStep',
  'foamCapStep', 'invWetBand', 'jumpLo', 'jumpInvRange', 'capLo2', 'capInvRange2', 'compressMin',
  'compressMax', 'dryDepth', 'stillDepth', 'flowX', 'flowZ', 'sweOn', 'sweOriginX', 'sweOriginZ',
  'sweInvDx', 'sweMaxX', 'sweMaxZ',
];

function createUniforms(): FieldUniforms {
  const f = {} as Record<ScalarKey, FU>;
  for (const key of SCALAR_KEYS) f[key] = uniform(0);
  return {
    f,
    cellBaseX: uniform(0, 'uint'),
    cellBaseZ: uniform(0, 'uint'),
    step: uniform(0, 'uint'),
    impulseCount: uniform(0, 'uint'),
    shiftX: uniform(0, 'int'),
    shiftZ: uniform(0, 'int'),
    sweWidth: uniform(2, 'int'),
    sweHeight: uniform(2, 'int'),
  };
}

function writeUniforms(u: FieldUniforms, v: WaterFieldUniformValues): void {
  for (const key of SCALAR_KEYS) u.f[key].value = v[key];
  u.cellBaseX.value = v.cellBaseX;
  u.cellBaseZ.value = v.cellBaseZ;
  u.step.value = v.step;
  u.impulseCount.value = v.impulseCount;
  u.shiftX.value = v.shiftX;
  u.shiftZ.value = v.shiftZ;
  u.sweWidth.value = v.sweWidth;
  u.sweHeight.value = v.sweHeight;
}

// ── The cell step ────────────────────────────────────────────────────────────

const lerp = (a: FloatNode, b: FloatNode, t: FloatNode): FloatNode => a.add(b.sub(a).mul(t));

/** `clamp` on i32 (the typings only declare the float overloads; WGSL and GLSL have the int one). */
const clampInt = clamp as unknown as (value: IntNode, lo: IntNode, hi: IntNode) => IntNode;

/** `smooth` in waterFieldReference.ts: t = clamp((x − lo)·inv); t²(3 − 2t). */
const smooth = (x: FloatNode, lo: FloatNode | number, invRange: FloatNode): FloatNode => {
  const t = clamp(x.sub(lo).mul(invRange), 0, 1).toVar();
  return t.mul(t).mul(float(3).sub(t.mul(2)));
};

/** `chopHash` in waterFieldCore.ts. */
const chopHash = (bx: UintNode, bz: UintNode, step: UintNode): FloatNode =>
  float(pcg(pcg(pcg(bx).add(bz)).add(step)).shiftRight(uint(8)))
    .mul(1 / 16777216)
    .mul(2)
    .sub(1);

interface CellSources {
  /** The previous state (either driver's read texture). */
  prev: TextureNode;
  /** The SWE frame's `sweFlowMap`. */
  swe: TextureNode;
  u: FieldUniforms;
  impulses: UniformArrayNode<'vec4'>;
  size: number;
}

/**
 * The new state of cell (i, j). Must be called inside a `Fn` (it declares
 * variables). Ordered exactly as `stepWaterFieldReference`.
 */
function buildCellStep(src: CellSources, i: IntNode, j: IntNode): Vec4Node {
  const { u, size } = src;
  const F = u.f;
  const last = size - 1;

  const loadPrev = (x: IntNode, z: IntNode): Vec4Node => {
    const inside = x.greaterThanEqual(0).and(x.lessThan(size)).and(z.greaterThanEqual(0)).and(z.lessThan(size));
    const texel = src.prev.load(ivec2(clampInt(x, int(0), int(last)), clampInt(z, int(0), int(last))));
    return inside.select(vec4(texel), vec4(0, 0, 0, 0));
  };

  const cellX = u.cellBaseX.add(uint(i)).toVar();
  const cellZ = u.cellBaseZ.add(uint(j)).toVar();
  const wx = float(cellX).sub(FIELD_CELL_OFFSET).mul(F.dx).toVar();
  const wz = float(cellZ).sub(FIELD_CELL_OFFSET).mul(F.dx).toVar();

  // 1. Forcing: the SWE (u, w, depth, div) at the cell centre, else the mean flow.
  const gx = wx.sub(F.sweOriginX).mul(F.sweInvDx).toVar();
  const gz = wz.sub(F.sweOriginZ).mul(F.sweInvDx).toVar();
  const inSwe = F.sweOn
    .greaterThan(0.5)
    .and(gx.greaterThanEqual(0))
    .and(gx.lessThanEqual(F.sweMaxX))
    .and(gz.greaterThanEqual(0))
    .and(gz.lessThanEqual(F.sweMaxZ));
  const sx0 = min(floor(gx), float(u.sweWidth.sub(2))).toVar();
  const sz0 = min(floor(gz), float(u.sweHeight.sub(2))).toVar();
  const sfx = gx.sub(sx0).toVar();
  const sfz = gz.sub(sz0).toVar();
  const sweLoad = (ox: number, oz: number): Vec4Node => {
    const x = clampInt(int(sx0).add(ox), int(0), u.sweWidth.sub(1));
    const z = clampInt(int(sz0).add(oz), int(0), u.sweHeight.sub(1));
    return vec4(src.swe.load(ivec2(x, z))).toVar();
  };
  const s00 = sweLoad(0, 0);
  const s10 = sweLoad(1, 0);
  const s01 = sweLoad(0, 1);
  const s11 = sweLoad(1, 1);
  const sweAt = (c: 'x' | 'y' | 'z' | 'w'): FloatNode =>
    lerp(lerp(s00[c], s10[c], sfx), lerp(s01[c], s11[c], sfx), sfz);
  const flowX = inSwe.select(sweAt('x'), F.flowX).toVar();
  const flowZ = inSwe.select(sweAt('y'), F.flowZ).toVar();
  const depth = inSwe.select(sweAt('z'), F.stillDepth).toVar();
  const div = inSwe.select(sweAt('w'), float(0)).toVar();

  // 3. Wave, then advection: the four texels around the back-traced point.
  const px = float(i.sub(u.shiftX)).sub(flowX.mul(F.dtInvDx)).toVar();
  const pz = float(j.sub(u.shiftZ)).sub(flowZ.mul(F.dtInvDx)).toVar();
  const x0 = floor(px).toVar();
  const z0 = floor(pz).toVar();
  const fx = px.sub(x0).toVar();
  const fz = pz.sub(z0).toVar();
  const ix0 = int(x0).toVar();
  const iz0 = int(z0).toVar();
  const texels = new Map<string, Vec4Node>();
  const T = (ox: number, oz: number): Vec4Node => {
    const key = `${ox},${oz}`;
    let node = texels.get(key);
    if (!node) {
      node = loadPrev(ix0.add(ox), iz0.add(oz)).toVar();
      texels.set(key, node);
    }
    return node;
  };
  const wave = (ox: number, oz: number) => {
    const t = T(ox, oz);
    const h = t.x;
    const lap = T(ox - 1, oz).x.add(T(ox + 1, oz).x).add(T(ox, oz - 1).x).add(T(ox, oz + 1).x).sub(h.mul(4));
    return {
      h: h.add(h.sub(t.y).mul(F.damp)).add(F.courant2.mul(lap)).toVar(),
      hp: h,
      foam: t.z,
    };
  };
  const w00 = wave(0, 0);
  const w10 = wave(1, 0);
  const w01 = wave(0, 1);
  const w11 = wave(1, 1);
  const blend = (c: 'h' | 'hp' | 'foam'): FloatNode =>
    lerp(lerp(w00[c], w10[c], fx), lerp(w01[c], w11[c], fx), fz);
  const h = blend('h').toVar();
  const hp = blend('hp').toVar();
  const foam = blend('foam').toVar();

  // Integer distances to the border, in floats (exact): GLSL has no mixed min.
  const fi = float(i);
  const fj = float(j);
  const edge = min(min(fi, float(last).sub(fi)), min(fj, float(last).sub(fj)));
  const sponge = lerp(F.spongeMin, float(1), min(edge.mul(F.invSponge), 1)).toVar();
  h.assign(h.mul(sponge));
  hp.assign(hp.mul(sponge));

  // 4. Chop: block-correlated noise where the flow is fast or diverging.
  const speed2 = flowX.mul(flowX).add(flowZ.mul(flowZ));
  const turb = smooth(speed2, F.chopLo2, F.chopInvRange2).add(min(abs(div).mul(F.chopDiv), 1)).toVar();
  const bx = cellX.shiftRight(uint(2)).toVar();
  const bz = cellZ.shiftRight(uint(2)).toVar();
  const tx = float(cellX.bitAnd(uint(3))).add(0.5).mul(0.25).toVar();
  const tz = float(cellZ.bitAnd(uint(3))).add(0.5).mul(0.25).toVar();
  const bx1 = bx.add(uint(1));
  const bz1 = bz.add(uint(1));
  const noise = lerp(
    lerp(chopHash(bx, bz, u.step), chopHash(bx1, bz, u.step), tx),
    lerp(chopHash(bx, bz1, u.step), chopHash(bx1, bz1, u.step), tx),
    tz,
  );
  h.assign(h.add(noise.mul(turb).mul(F.chopStep)));

  // 5. Impulses: ring dents.
  Loop({ start: uint(0), end: u.impulseCount, type: 'uint', condition: '<' }, ({ i: k }) => {
    const v = src.impulses.element(k);
    const ddx = wx.sub(v.x);
    const ddz = wz.sub(v.y);
    const q = float(1).sub(ddx.mul(ddx).add(ddz.mul(ddz)).mul(v.z)).toVar();
    If(q.greaterThan(0), () => {
      h.assign(h.add(v.w.mul(q.mul(q))));
    });
  });

  // 7. Spray potential.
  const dhdt = h.sub(hp).mul(F.invDt);
  const spray = min(abs(div.sub(dhdt.mul(F.invWaveDepth))), FIELD_SPRAY_MAX);

  // 6. Foam.
  const gxh = w10.h.sub(w00.h).mul(F.invDx);
  const gzh = w01.h.sub(w00.h).mul(F.invDx);
  const slope2 = gxh.mul(gxh).add(gzh.mul(gzh));
  const compress = min(F.compressMax, max(F.compressMin, float(1).sub(div.mul(F.dt))));
  foam.assign(foam.mul(compress).mul(F.foamDecay));
  const bank = float(1).sub(smooth(depth, 0, F.invWetBand));
  const jump = smooth(div, F.jumpLo, F.jumpInvRange);
  const cap = smooth(slope2, F.capLo2, F.capInvRange2);
  foam.assign(foam.add(bank.mul(F.foamBankStep).add(jump.mul(F.foamJumpStep)).add(cap.mul(F.foamCapStep))));
  foam.assign(min(1, max(0, foam)));

  // 2. A dry cell is a wall.
  return depth.greaterThan(F.dryDepth).select(vec4(h, hp, foam, spray), vec4(0, 0, 0, 0));
}

// ── Drivers ──────────────────────────────────────────────────────────────────

/** 2 × 2 RGBA16F zeros: the SWE input while no frame forces the field. */
function zeroSweTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint16Array(16), 2, 2, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.needsUpdate = true;
  return tex;
}

interface Driver {
  readonly textures: readonly [THREE.Texture, THREE.Texture];
  /** Step reading `textures[from]` into the other. */
  run(renderer: WaterFieldRenderer, from: 0 | 1): void;
  dispose(): void;
}

function computeDriver(
  size: number,
  sweNode: TextureNode,
  u: FieldUniforms,
  impulses: UniformArrayNode<'vec4'>,
): Driver {
  const make = () => {
    const tex = new StorageTexture(size, size);
    tex.type = THREE.HalfFloatType;
    tex.format = THREE.RGBAFormat;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    return tex;
  };
  const textures: [StorageTexture, StorageTexture] = [make(), make()];
  const kernel = (read: StorageTexture, write: StorageTexture): ComputeNode =>
    Fn(() => {
      const index = instanceIndex;
      const i = int(index.mod(uint(size))).toVar();
      const j = int(index.div(uint(size))).toVar();
      const value = buildCellStep({ prev: texture(read), swe: sweNode, u, impulses, size }, i, j);
      textureStore(write, uvec2(uint(i), uint(j)), value).toWriteOnly();
    })().compute(size * size);
  const kernels = [kernel(textures[0], textures[1]), kernel(textures[1], textures[0])] as const;
  return {
    textures,
    run(renderer, from) {
      renderer.compute(kernels[from]);
    },
    dispose() {
      kernels[0].dispose();
      kernels[1].dispose();
      textures[0].dispose();
      textures[1].dispose();
    },
  };
}

function fragmentDriver(
  size: number,
  sweNode: TextureNode,
  u: FieldUniforms,
  impulses: UniformArrayNode<'vec4'>,
): Driver {
  const make = () =>
    new THREE.RenderTarget(size, size, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
    });
  const targets = [make(), make()] as const;
  const pass = (read: THREE.Texture) => {
    const material = new NodeMaterial();
    material.depthTest = false;
    material.depthWrite = false;
    material.blending = THREE.NoBlending;
    material.toneMapped = false;
    material.fog = false;
    // screenCoordinate's row is the texel row `load` reads on both backends
    // (three flips both for a render target on WebGL2).
    material.fragmentNode = Fn(() => {
      const c = floor(screenCoordinate).toVar();
      return buildCellStep({ prev: texture(read), swe: sweNode, u, impulses, size }, int(c.x), int(c.y));
    })();
    return { material, quad: new QuadMesh(material) };
  };
  const passes = [pass(targets[0].texture), pass(targets[1].texture)] as const;
  return {
    textures: [targets[0].texture, targets[1].texture],
    run(renderer, from) {
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(targets[from === 0 ? 1 : 0]);
      passes[from].quad.render(renderer as never);
      renderer.setRenderTarget(previous);
    },
    dispose() {
      for (const p of passes) p.material.dispose();
      targets[0].dispose();
      targets[1].dispose();
    },
  };
}

/** A field of `size` × `size` cells, all zero (still water, no foam) until stepped. */
export function createWaterField(size: number, driverKind: WaterFieldDriver): WaterField {
  if (!(Number.isInteger(size) && size >= 8 && size <= 2048)) {
    throw new Error(`[waterField] size ${size} is outside [8, 2048]`);
  }
  const u = createUniforms();
  const impulseVectors = Array.from({ length: MAX_FIELD_IMPULSES }, () => new THREE.Vector4());
  const impulses = uniformArray(impulseVectors, 'vec4') as UniformArrayNode<'vec4'>;
  const zeroSwe = zeroSweTexture();
  const sweNode = texture(zeroSwe);
  const driver =
    driverKind === 'compute'
      ? computeDriver(size, sweNode, u, impulses)
      : fragmentDriver(size, sweNode, u, impulses);

  /** Index of the texture holding the current state. */
  let current: 0 | 1 = 0;
  let steps = 0;
  let readback: { buffer: StorageBufferNode<'vec4'>; kernels: [ComputeNode, ComputeNode] } | null = null;

  return {
    size,
    driver: driverKind,
    get texture() {
      return driver.textures[current];
    },
    get steps() {
      return steps;
    },
    step(renderer, input, sweTexture) {
      const values = waterFieldUniformValues({ ...input, size });
      writeUniforms(u, values);
      for (let k = 0; k < values.impulseCount; k += 1) {
        impulseVectors[k].fromArray(input.impulses, k * IMPULSE_STRIDE);
      }
      sweNode.value = values.sweOn === 1 && sweTexture ? sweTexture : zeroSwe;
      driver.run(renderer, current);
      current = current === 0 ? 1 : 0;
      steps += 1;
    },
    async read(renderer) {
      let rb = readback;
      if (!rb) {
        const buffer = instancedArray(size * size, 'vec4') as StorageBufferNode<'vec4'>;
        const copy = (from: THREE.Texture): ComputeNode =>
          Fn(() => {
            const index = instanceIndex;
            const i = int(index.mod(uint(size)));
            const j = int(index.div(uint(size)));
            buffer.element(index).assign(texture(from).load(ivec2(i, j)));
          })().compute(size * size);
        rb = { buffer, kernels: [copy(driver.textures[0]), copy(driver.textures[1])] };
        readback = rb;
      }
      renderer.compute(rb.kernels[current]);
      const data = await renderer.getArrayBufferAsync(rb.buffer.value);
      return new Float32Array(data.slice(0, size * size * 16));
    },
    dispose() {
      driver.dispose();
      zeroSwe.dispose();
      readback?.kernels[0].dispose();
      readback?.kernels[1].dispose();
      readback = null;
    },
  };
}
