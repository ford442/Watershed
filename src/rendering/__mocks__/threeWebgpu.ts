/**
 * Test stub for the ESM-only `three/webgpu` and `three/tsl` subpath exports.
 *
 * Vitest aliases these subpaths to this file (see vitest.config.ts) so unit
 * tests can import `RiverNodeMaterial.ts` without loading the real WebGPU
 * bundle. Vite continues to use the real `three/webgpu` bundle in the browser.
 */

import * as THREE from 'three';

/**
 * The node getters intentionally return undefined so the stub behaves like a
 * plain material, but tests still need to see that a graph was assigned — so
 * each assignment is mirrored into `userData.__nodeSlots`.
 */
function recordNodeSlot(material: THREE.Material, slot: string, value: unknown): void {
  const slots = (material.userData['__nodeSlots'] ?? {}) as Record<string, unknown>;
  slots[slot] = value;
  material.userData['__nodeSlots'] = slots;
}

/**
 * What every stub node getter returns. At runtime it is `undefined`, exactly as
 * on a plain three material (which has no node slots, so `Material.setValues`
 * skips such keys); the declared type is the `null` that three's node-library
 * augmentation of MeshBasicMaterial / MeshStandardMaterial allows, so the
 * accessors below keep the base class's property types.
 */
const UNSET_NODE = undefined as unknown as null;

type BasicNodeSlot<K extends 'colorNode' | 'positionNode' | 'opacityNode'> = THREE.MeshBasicMaterial[K];
type StandardNodeSlot<K extends 'colorNode' | 'positionNode' | 'roughnessNode'> = THREE.MeshStandardMaterial[K];

export class MeshBasicNodeMaterial extends THREE.MeshBasicMaterial {
  override lights = true;
  private _nodeProps: Record<string, unknown> = {};

  constructor(parameters: THREE.MeshBasicMaterialParameters = {}) {
    super(parameters);
    (this as any).type = 'MeshBasicNodeMaterial';
  }

  override set colorNode(value: BasicNodeSlot<'colorNode'>) {
    this._nodeProps['colorNode'] = value;
    recordNodeSlot(this, 'colorNode', value);
  }
  override get colorNode(): BasicNodeSlot<'colorNode'> {
    return UNSET_NODE;
  }

  override set positionNode(value: BasicNodeSlot<'positionNode'>) {
    this._nodeProps['positionNode'] = value;
    recordNodeSlot(this, 'positionNode', value);
  }
  override get positionNode(): BasicNodeSlot<'positionNode'> {
    return UNSET_NODE;
  }

  override set opacityNode(value: BasicNodeSlot<'opacityNode'>) {
    this._nodeProps['opacityNode'] = value;
    recordNodeSlot(this, 'opacityNode', value);
  }
  override get opacityNode(): BasicNodeSlot<'opacityNode'> {
    return UNSET_NODE;
  }
}

export class PointsNodeMaterial extends MeshBasicNodeMaterial {
  constructor(parameters: THREE.PointsMaterialParameters = {}) {
    super(parameters as THREE.MeshBasicMaterialParameters);
    (this as { type: string }).type = 'PointsNodeMaterial';
  }

  set sizeNode(value: unknown) {
    recordNodeSlot(this, 'sizeNode', value);
  }
  get sizeNode() {
    return undefined;
  }
}

export class MeshStandardNodeMaterial extends THREE.MeshStandardMaterial {
  private _nodeProps: Record<string, unknown> = {};

  constructor(parameters: THREE.MeshStandardMaterialParameters = {}) {
    // Filter undefined entries to avoid THREE.Material warnings in the stub.
    const defined: THREE.MeshStandardMaterialParameters = {};
    for (const [key, value] of Object.entries(parameters)) {
      if (value !== undefined) {
        (defined as any)[key] = value;
      }
    }
    super(defined);
    (this as any).type = 'MeshStandardNodeMaterial';
  }

  // Absorb TSL node graph assignments from createRiverNodeMaterial() so the
  // Jest WebGLRenderer stub compiles this as a plain MeshStandardMaterial.
  override set colorNode(value: StandardNodeSlot<'colorNode'>) {
    this._nodeProps['colorNode'] = value;
    recordNodeSlot(this, 'colorNode', value);
  }
  override get colorNode(): StandardNodeSlot<'colorNode'> {
    return UNSET_NODE;
  }

  override set roughnessNode(value: StandardNodeSlot<'roughnessNode'>) {
    this._nodeProps['roughnessNode'] = value;
  }
  override get roughnessNode(): StandardNodeSlot<'roughnessNode'> {
    return UNSET_NODE;
  }

  override set positionNode(value: StandardNodeSlot<'positionNode'>) {
    this._nodeProps['positionNode'] = value;
    recordNodeSlot(this, 'positionNode', value);
  }
  override get positionNode(): StandardNodeSlot<'positionNode'> {
    return UNSET_NODE;
  }
}

/**
 * Minimal WebGPURenderer double. Unit tests never touch a GPU, so this behaves
 * like a WebGLRenderer that reports `isWebGPURenderer` and a WebGL backend —
 * which is exactly what `forceWebGL: true` produces in the browser.
 */
export class WebGPURenderer extends THREE.WebGLRenderer {
  /** The parameters the most recent instance was constructed with. */
  static lastParameters: Record<string, unknown> | null = null;

  isWebGPURenderer = true;
  backend: { isWebGPUBackend: boolean; capabilities: { getUniformBufferLimit(): number } };

  constructor(parameters: THREE.WebGLRendererParameters & { forceWebGL?: boolean } = {}) {
    WebGPURenderer.lastParameters = { ...parameters };
    // A supplied `context` reaches the WebGLRenderer super untouched, so the
    // double, like the real WebGL2 backend, never calls getContext itself.
    const { forceWebGL, ...rest } = parameters;
    super(rest);
    // MAX_UNIFORM_BLOCK_SIZE's WebGL2 floor: what r185 reads to size instance-matrix blocks.
    this.backend = { isWebGPUBackend: !forceWebGL, capabilities: { getUniformBufferLimit: () => 16384 } };
  }

  async init(): Promise<void> {
    // no-op: the real renderer negotiates an adapter here
  }
}

/**
 * Node test double. Any property access returns another node, so the fluent TSL
 * chains in the real materials build without a WebGPU runtime.
 *
 * `.value` is real state, not a constant: uniform nodes are how the render loop
 * talks to a material every frame, so tests need writes to stick and read back.
 */
function createNode(label = 'node', seed?: unknown): any {
  const state = { value: seed ?? 0 };
  return new Proxy(function () {}, {
    get(_, prop) {
      if (prop === 'toString') return () => `[Node ${label}]`;
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === 'value') return state.value;
      if (prop === 'type') return 'Node';
      if (prop === 'isNode') return true;
      return createNode(`${label}.${String(prop)}`);
    },
    set(_, prop, next) {
      if (prop === 'value') {
        state.value = next;
      }
      return true;
    },
    apply(_, __, args) {
      // `uniform(x)` / `texture(x)` seed their node with the initial value, which
      // is what a material's constructor-time defaults rely on.
      return createNode(`${label}(...)`, args[0]);
    },
  });
}

// TSL-like node factory exports used by RiverNodeMaterial.ts and its helpers.
/** What a no-input `Fn` is handed in place of r185's NodeBuilder: a geometry with every attribute. */
const STUB_NODE_BUILDER = {
  geometry: { hasAttribute: () => true },
  object: {},
  material: new THREE.MeshBasicMaterial(),
};

export function Fn(builder: any) {
  return (...args: any[]) => {
    if (typeof builder !== 'function') return builder;
    // r185 calls a no-input Fn with the NodeBuilder (`Fn((builder) => …)()`), others with their inputs.
    return args.length === 0 && builder.length === 1 ? builder(STUB_NODE_BUILDER) : builder(args);
  };
}
export const float = createNode('float');
export const vec2 = createNode('vec2');
export const vec3 = createNode('vec3');
export const uniform = createNode('uniform');
export const attribute = createNode('attribute');
export const texture = createNode('texture');
export const uv = createNode('uv');
export const positionWorld = createNode('positionWorld');
export const normalWorld = createNode('normalWorld');
export const cameraPosition = createNode('cameraPosition');
export const smoothstep = createNode('smoothstep');
export const mix = createNode('mix');
export const dot = createNode('dot');
export const normalize = createNode('normalize');
export const sin = createNode('sin');
export const clamp = createNode('clamp');
export const max = createNode('max');
export const min = createNode('min');
export const pow = createNode('pow');
export const abs = createNode('abs');
export const step = createNode('step');
export const fract = createNode('fract');
export const floor = createNode('floor');
export const mul = createNode('mul');
export const cos = createNode('cos');
export const cross = createNode('cross');
export const length = createNode('length');
export const reflect = createNode('reflect');
export const positionLocal = createNode('positionLocal');
export const vec4 = createNode('vec4');
export const materialColor = createNode('materialColor');
export const materialRoughness = createNode('materialRoughness');
export const mod = createNode('mod');
export const instanceMatrix = createNode('instanceMatrix');
export const pointUV = createNode('pointUV');
// #399 phase A — water surface stage split, planar reflection, god rays.
export const varying = createNode('varying');
export const positionGeometry = createNode('positionGeometry');
export const modelWorldMatrix = createNode('modelWorldMatrix');
export const cameraProjectionMatrix = createNode('cameraProjectionMatrix');
export const cameraViewMatrix = createNode('cameraViewMatrix');
// #594 B.2: point sprites, the mist billboard, the rainbow's world normal.
export const Discard = createNode('Discard');
export const screenDPR = createNode('screenDPR');
export const modelViewMatrix = createNode('modelViewMatrix');
export const modelWorldMatrixInverse = createNode('modelWorldMatrixInverse');
export const select = createNode('select');
export const distance = createNode('distance');
// #555 A.2 parity residue: the foliage / critter twins' stage hooks (materials/tsl/stageHooks.ts).
export const atan = createNode('atan');
export const buffer = createNode('buffer');
export const diffuseColor = createNode('diffuseColor');
export const instanceIndex = createNode('instanceIndex');
export const instancedBufferAttribute = createNode('instancedBufferAttribute');
export const instancedDynamicBufferAttribute = createNode('instancedDynamicBufferAttribute');
export const mat4 = createNode('mat4');
export const materialEmissive = createNode('materialEmissive');
export const materialOpacity = createNode('materialOpacity');
export const normalLocal = createNode('normalLocal');
export const normalViewGeometry = createNode('normalViewGeometry');
export const normalWorldGeometry = createNode('normalWorldGeometry');
export const positionPrevious = createNode('positionPrevious');
export const positionView = createNode('positionView');
export const property = createNode('property');
export const storage = createNode('storage');
export const subBuild = createNode('subBuild');
export const transformNormal = createNode('transformNormal');
// …and the river / canyon twins' GLSL-faithful varyings.
export const reference = createNode('reference');
export const normalGeometry = createNode('normalGeometry');
// …and the moon twin's terminator on the final fragment.
export const output = createNode('output');
export const transformNormalToView = createNode('transformNormalToView');
/** The `TSL` namespace `three/webgpu` exports, for the members `three/tsl` does not re-export. */
export const TSL = {
  instanceColor: createNode('instanceColor'),
  OnFrameUpdate: createNode('OnFrameUpdate'),
  OnObjectUpdate: createNode('OnObjectUpdate'),
};

/**
 * Light node classes. Real `three/webgpu` exports these; the node light bridge
 * pairs them with `three`'s core light classes, so the stub only needs each name
 * to be a distinct constructor.
 */
class StubLightNode {
  constructor(public light: unknown) {}
}
export class AmbientLightNode extends StubLightNode {}
export class DirectionalLightNode extends StubLightNode {}
export class HemisphereLightNode extends StubLightNode {}
export class PointLightNode extends StubLightNode {}
export class RectAreaLightNode extends StubLightNode {}
export class SpotLightNode extends StubLightNode {}
export class LightProbeNode extends StubLightNode {}

/** Remaining node material classes, so the bridge can pair them by type string. */
export class MeshLambertNodeMaterial extends MeshStandardNodeMaterial {}
export class MeshMatcapNodeMaterial extends MeshStandardNodeMaterial {}
export class MeshNormalNodeMaterial extends MeshStandardNodeMaterial {}
export class MeshPhongNodeMaterial extends MeshStandardNodeMaterial {}
export class MeshPhysicalNodeMaterial extends MeshStandardNodeMaterial {}
export class MeshToonNodeMaterial extends MeshStandardNodeMaterial {}
export class LineBasicNodeMaterial extends MeshBasicNodeMaterial {}
export class LineDashedNodeMaterial extends MeshBasicNodeMaterial {}
export class ShadowNodeMaterial extends MeshBasicNodeMaterial {}
export class SpriteNodeMaterial extends MeshBasicNodeMaterial {}

// Node post (epic #434 B2): `nodePostPipeline.ts` builds its graph from these.
export const If = createNode('If');
export const Loop = createNode('Loop');
export const Break = createNode('Break');
export const int = createNode('int');
export const pass = createNode('pass');
export const screenUV = createNode('screenUV');
export const convertToTexture = createNode('convertToTexture');
export const perspectiveDepthToViewZ = createNode('perspectiveDepthToViewZ');
export const renderOutput = createNode('renderOutput');

// Temporal AA (#669 A): the scene's motion output and the history resolve.
export const context = createNode('context');
export const exp = createNode('exp');
export const ivec2 = createNode('ivec2');
export const mediumpModelViewMatrix = createNode('mediumpModelViewMatrix');
export const passTexture = createNode('passTexture');
export const sqrt = createNode('sqrt');

/** `mrt(...)` double: the outputs and the blend mode each was given. */
export class MRTNode {
  blendModes: Record<string, unknown> = { output: 'material' };
  constructor(public outputNodes: Record<string, unknown>) {}
  setBlendMode(name: string, blend: unknown): this {
    this.blendModes[name] = blend;
    return this;
  }
  getBlendMode(name: string): unknown {
    return this.blendModes[name];
  }
}
export const mrt = (outputs: Record<string, unknown>): MRTNode => new MRTNode(outputs);

export const NodeUpdateType = { NONE: 'none', FRAME: 'frame', RENDER: 'render', OBJECT: 'object' };

export class TempNode {
  updateBeforeType = NodeUpdateType.NONE;
  constructor(public nodeType: string | null = null) {}
  dispose(): void {}
}

export class NodeMaterial extends THREE.Material {}

/** Draws nothing; counts what it was asked to. */
export class QuadMesh {
  static renders = 0;
  material: unknown = null;
  name = '';
  render(): void {
    QuadMesh.renders += 1;
  }
}

export const RendererUtils = {
  resetRendererState: (): object => ({}),
  restoreRendererState: (): void => {},
};

/** Node `RenderPipeline` double: records the output graph, renders nothing. */
export class RenderPipeline {
  outputNode: unknown;
  outputColorTransform = true;
  needsUpdate = true;
  renderCount = 0;

  constructor(
    public renderer: unknown,
    outputNode?: unknown,
  ) {
    this.outputNode = outputNode;
  }

  render(): void {
    this.renderCount += 1;
  }

  dispose(): void {}
}
