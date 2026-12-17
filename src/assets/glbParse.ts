/**
 * glbParse — an authored pack's `.glb` as plain typed arrays, three-free (#597 B.1).
 *
 * The sim worker runs this for `PARSE_GLB` (simWorkerCore.ts): it reads the GLB container,
 * decodes every EXT_meshopt_compression buffer view with meshoptimizer's decoder, and copies
 * each accessor the scene uses into its own dense typed array, so the result is a handful of
 * transferable `ArrayBuffer`s plus a small node / material table. The main thread then only
 * wraps those arrays in `BufferAttribute`s (glbBuild.ts) — no JSON walk, no meshopt decode,
 * no accessor copy on the frame that crosses a biome boundary. Under `?simWorker=0` (or with no
 * live worker) AssetPack runs this same function on the main thread, so both paths produce
 * identical attribute buffers by construction; `glbParse.test.ts` pins that, and pins the
 * arrays against three's GLTFLoader.
 *
 * Scope is what scripts/build-assets.mjs writes: one GLB with an embedded BIN chunk, triangle
 * lists, KHR_mesh_quantization (normalized integer attributes, dequantised by the node's
 * transform), factor-only PBR materials. Anything else — textures, sparse accessors, a URI
 * buffer, a non-triangle mode — throws `GlbUnsupportedError`, and AssetPack decodes that pack
 * with GLTFLoader on the main thread as before.
 */

/** The typed arrays an attribute or index can come back as. */
export type GlbArray = Float32Array | Int8Array | Uint8Array | Int16Array | Uint16Array | Uint32Array;

export interface GlbAttribute {
  readonly array: GlbArray;
  readonly itemSize: number;
  readonly normalized: boolean;
}

/** glTF attribute semantic → three attribute name (the ones the game's materials read). */
const ATTRIBUTE_NAMES = {
  POSITION: 'position',
  NORMAL: 'normal',
  TANGENT: 'tangent',
  TEXCOORD_0: 'uv',
  TEXCOORD_1: 'uv1',
  COLOR_0: 'color',
} as const;

export type GlbAttributeName = (typeof ATTRIBUTE_NAMES)[keyof typeof ATTRIBUTE_NAMES];

export interface GlbPrimitive {
  readonly attributes: Partial<Record<GlbAttributeName, GlbAttribute>>;
  readonly index: Uint8Array | Uint16Array | Uint32Array | null;
  /** Index into `ParsedGlb.materials`, or -1 for the glTF default material. */
  readonly material: number;
}

export interface GlbNode {
  readonly name: string;
  readonly matrix?: readonly number[];
  readonly translation?: readonly number[];
  readonly rotation?: readonly number[];
  readonly scale?: readonly number[];
  /** The node's mesh name and primitives, or null for a transform-only node. */
  readonly mesh: { readonly name: string; readonly primitives: readonly GlbPrimitive[] } | null;
  readonly children: readonly number[];
}

export interface GlbMaterial {
  readonly name: string;
  /** Linear RGBA (glTF `baseColorFactor`). */
  readonly color: readonly [number, number, number, number];
  readonly metalness: number;
  readonly roughness: number;
  /** Linear RGB. */
  readonly emissive: readonly [number, number, number];
  readonly doubleSided: boolean;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly alphaCutoff: number;
}

/** One parsed GLB: every node the levels reach, the materials, and the level roots. */
export interface ParsedGlb {
  readonly nodes: readonly GlbNode[];
  readonly materials: readonly GlbMaterial[];
  /** `levels[i]` is the node index of `lod<i>` (scripts/build-assets.mjs names them). */
  readonly levels: readonly number[];
}

/** The GLB uses something this parser does not cover; decode it with GLTFLoader instead. */
export class GlbUnsupportedError extends Error {
  constructor(message: string) {
    super(`glb parse: ${message}`);
    this.name = 'GlbUnsupportedError';
  }
}

/** A meshopt decoder, the part this module calls (structural: `meshoptimizer/decoder` in the game, any decoder in a test). */
export interface MeshoptDecoderLike {
  decodeGltfBuffer(target: Uint8Array, count: number, size: number, source: Uint8Array, mode: string, filter?: string): void;
}

// --- glTF JSON, the fields read here ---------------------------------------------------------

interface JsonBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  extensions?: {
    EXT_meshopt_compression?: {
      buffer: number;
      byteOffset?: number;
      byteLength: number;
      byteStride: number;
      count: number;
      mode: string;
      filter?: string;
    };
  };
}
interface JsonAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: unknown;
}
interface JsonPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
}
interface JsonMaterial {
  name?: string;
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
    metallicFactor?: number;
    roughnessFactor?: number;
    baseColorTexture?: unknown;
    metallicRoughnessTexture?: unknown;
  };
  emissiveFactor?: number[];
  doubleSided?: boolean;
  alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
  alphaCutoff?: number;
}
interface JsonNode {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}
interface JsonGltf {
  buffers?: Array<{ byteLength: number; uri?: string }>;
  bufferViews?: JsonBufferView[];
  accessors?: JsonAccessor[];
  meshes?: Array<{ name?: string; primitives: JsonPrimitive[] }>;
  materials?: JsonMaterial[];
  nodes?: JsonNode[];
  textures?: unknown[];
  images?: unknown[];
  extensionsRequired?: string[];
}

/** Extensions this parser implements (others in `extensionsRequired` → unsupported). */
const SUPPORTED_REQUIRED = new Set(['EXT_meshopt_compression', 'KHR_mesh_quantization']);

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

type ArrayCtor =
  | Float32ArrayConstructor
  | Int8ArrayConstructor
  | Uint8ArrayConstructor
  | Int16ArrayConstructor
  | Uint16ArrayConstructor
  | Uint32ArrayConstructor;

const COMPONENT_TYPES: Record<number, ArrayCtor> = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
};

function readContainer(bytes: ArrayBuffer): { json: JsonGltf; bin: Uint8Array | null } {
  const view = new DataView(bytes);
  // A broken file is an Error, not GlbUnsupportedError: GLTFLoader cannot read it either, so
  // fetching the loader chunk for it would only fail a second time (the pack keeps its primitive).
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== GLB_MAGIC) throw new Error('glb parse: not a GLB');
  if (view.getUint32(4, true) !== 2) throw new Error('glb parse: not glTF 2.0');
  let json: JsonGltf | null = null;
  let bin: Uint8Array | null = null;
  let offset = 12;
  const end = Math.min(view.getUint32(8, true), bytes.byteLength);
  while (offset + 8 <= end) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    if (offset + 8 + length > end) throw new Error(`glb parse: a chunk runs past the end of the file (${end} B)`);
    const body = new Uint8Array(bytes, offset + 8, length);
    if (type === CHUNK_JSON) json = JSON.parse(new TextDecoder().decode(body)) as JsonGltf;
    else if (type === CHUNK_BIN) bin = body;
    offset += 8 + length;
  }
  if (!json) throw new Error('glb parse: no JSON chunk');
  return { json, bin };
}

function materialOf(json: JsonMaterial): GlbMaterial {
  const pbr = json.pbrMetallicRoughness ?? {};
  if (pbr.baseColorTexture || pbr.metallicRoughnessTexture) throw new GlbUnsupportedError('textured material');
  const c = pbr.baseColorFactor ?? [1, 1, 1, 1];
  const e = json.emissiveFactor ?? [0, 0, 0];
  return {
    name: json.name ?? '',
    color: [c[0] ?? 1, c[1] ?? 1, c[2] ?? 1, c[3] ?? 1],
    metalness: pbr.metallicFactor ?? 1,
    roughness: pbr.roughnessFactor ?? 1,
    emissive: [e[0] ?? 0, e[1] ?? 0, e[2] ?? 0],
    doubleSided: json.doubleSided ?? false,
    alphaMode: json.alphaMode ?? 'OPAQUE',
    alphaCutoff: json.alphaCutoff ?? 0.5,
  };
}

/**
 * Parse one GLB into transferable arrays. `levelCount` is the manifest's LOD ladder length:
 * nodes `lod0` … `lod<levelCount-1>` must exist. Throws `GlbUnsupportedError` for anything
 * outside the scope above (the caller decodes with GLTFLoader), or a plain Error for a
 * malformed file.
 */
export function parseGlb(bytes: ArrayBuffer, levelCount: number, decoder: MeshoptDecoderLike): ParsedGlb {
  const { json, bin } = readContainer(bytes);
  for (const ext of json.extensionsRequired ?? []) {
    if (!SUPPORTED_REQUIRED.has(ext)) throw new GlbUnsupportedError(`required extension ${ext}`);
  }
  if ((json.textures?.length ?? 0) > 0 || (json.images?.length ?? 0) > 0) throw new GlbUnsupportedError('textures');

  const buffers = json.buffers ?? [];
  const bufferViews = json.bufferViews ?? [];
  const accessors = json.accessors ?? [];
  const meshes = json.meshes ?? [];
  const jsonNodes = json.nodes ?? [];

  /** Buffer `i`'s bytes: buffer 0 is the BIN chunk; a meshopt fallback buffer has none. */
  const bufferBytes = (index: number): Uint8Array => {
    const buffer = buffers[index];
    if (!buffer) throw new Error(`glb parse: no buffer ${index}`);
    if (buffer.uri !== undefined) throw new GlbUnsupportedError('external buffer');
    if (index !== 0 || !bin) throw new Error(`glb parse: buffer ${index} has no data (a meshopt fallback read raw)`);
    return bin;
  };

  const viewCache = new Map<number, Uint8Array>();
  const viewBytes = (index: number): Uint8Array => {
    const cached = viewCache.get(index);
    if (cached) return cached;
    const bv = bufferViews[index];
    if (!bv) throw new Error(`glb parse: no bufferView ${index}`);
    const meshopt = bv.extensions?.EXT_meshopt_compression;
    let out: Uint8Array;
    if (meshopt) {
      const source = bufferBytes(meshopt.buffer);
      const start = meshopt.byteOffset ?? 0;
      out = new Uint8Array(meshopt.count * meshopt.byteStride);
      decoder.decodeGltfBuffer(
        out,
        meshopt.count,
        meshopt.byteStride,
        source.subarray(start, start + meshopt.byteLength),
        meshopt.mode,
        meshopt.filter,
      );
    } else {
      const source = bufferBytes(bv.buffer);
      const start = bv.byteOffset ?? 0;
      out = source.subarray(start, start + bv.byteLength);
    }
    viewCache.set(index, out);
    return out;
  };

  const accessorCache = new Map<number, GlbAttribute>();
  /** Accessor `i` as a dense array on its own buffer (always a copy: transferable, unstrided). */
  const accessor = (index: number): GlbAttribute => {
    const cached = accessorCache.get(index);
    if (cached) return cached;
    const acc = accessors[index];
    if (!acc) throw new Error(`glb parse: no accessor ${index}`);
    if (acc.sparse) throw new GlbUnsupportedError('sparse accessor');
    const Ctor = COMPONENT_TYPES[acc.componentType];
    const itemSize = COMPONENTS[acc.type];
    if (!Ctor || !itemSize) throw new Error(`glb parse: accessor ${index} has type ${acc.type}/${acc.componentType}`);
    const array = new Ctor(acc.count * itemSize);
    if (acc.bufferView !== undefined) {
      const source = viewBytes(acc.bufferView);
      const elementBytes = Ctor.BYTES_PER_ELEMENT;
      const packed = itemSize * elementBytes;
      const stride = bufferViews[acc.bufferView]?.byteStride ?? packed;
      const base = acc.byteOffset ?? 0;
      const out = new Uint8Array(array.buffer);
      if (stride === packed) {
        out.set(source.subarray(base, base + acc.count * packed));
      } else {
        for (let i = 0; i < acc.count; i += 1) {
          const from = base + i * stride;
          out.set(source.subarray(from, from + packed), i * packed);
        }
      }
    }
    const attribute: GlbAttribute = { array, itemSize, normalized: acc.normalized ?? false };
    accessorCache.set(index, attribute);
    return attribute;
  };

  const primitiveOf = (prim: JsonPrimitive): GlbPrimitive => {
    if ((prim.mode ?? 4) !== 4) throw new GlbUnsupportedError(`primitive mode ${prim.mode}`);
    const attributes: Partial<Record<GlbAttributeName, GlbAttribute>> = {};
    for (const [semantic, index] of Object.entries(prim.attributes)) {
      const name = ATTRIBUTE_NAMES[semantic as keyof typeof ATTRIBUTE_NAMES];
      if (name) attributes[name] = accessor(index);
    }
    if (!attributes.position) throw new Error('glb parse: a primitive has no POSITION');
    let index: GlbPrimitive['index'] = null;
    if (prim.indices !== undefined) {
      const array = accessor(prim.indices).array;
      if (!(array instanceof Uint8Array || array instanceof Uint16Array || array instanceof Uint32Array)) {
        throw new Error('glb parse: indices are not unsigned integers');
      }
      index = array;
    }
    return { attributes, index, material: prim.material ?? -1 };
  };

  // Only the nodes the levels reach: a level is a subtree, and the decoded scene's other
  // roots (there are none today) would be dead weight on the wire.
  const levelIndex = new Map<string, number>();
  jsonNodes.forEach((node, i) => {
    if (node.name && /^lod\d+$/.test(node.name) && !levelIndex.has(node.name)) levelIndex.set(node.name, i);
  });
  const levelsJson: number[] = [];
  for (let i = 0; i < levelCount; i += 1) {
    const found = levelIndex.get(`lod${i}`);
    if (found === undefined) throw new Error(`glb parse: no lod${i} node (manifest lists ${levelCount})`);
    levelsJson.push(found);
  }

  const remap = new Map<number, number>();
  const nodes: GlbNode[] = [];
  const visit = (index: number, depth: number): number => {
    const known = remap.get(index);
    if (known !== undefined) return known;
    if (depth > 64) throw new Error('glb parse: node graph too deep (a cycle?)');
    const node = jsonNodes[index];
    if (!node) throw new Error(`glb parse: no node ${index}`);
    const slot = nodes.length;
    remap.set(index, slot);
    nodes.push(null as unknown as GlbNode); // filled below, after the children have slots
    const mesh = node.mesh !== undefined ? meshes[node.mesh] : undefined;
    if (node.mesh !== undefined && !mesh) throw new Error(`glb parse: no mesh ${node.mesh}`);
    const children = (node.children ?? []).map((child) => visit(child, depth + 1));
    nodes[slot] = {
      name: node.name ?? '',
      ...(node.matrix ? { matrix: node.matrix } : {}),
      ...(node.translation ? { translation: node.translation } : {}),
      ...(node.rotation ? { rotation: node.rotation } : {}),
      ...(node.scale ? { scale: node.scale } : {}),
      mesh: mesh ? { name: mesh.name ?? '', primitives: mesh.primitives.map(primitiveOf) } : null,
      children,
    };
    return slot;
  };
  const levels = levelsJson.map((index) => visit(index, 0));

  return { nodes, materials: (json.materials ?? []).map(materialOf), levels };
}

/** Every distinct buffer a parse result holds, for the transfer list. */
export function parsedGlbTransferables(parsed: ParsedGlb): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  for (const node of parsed.nodes) {
    for (const prim of node.mesh?.primitives ?? []) {
      for (const attribute of Object.values(prim.attributes)) seen.add(attribute.array.buffer as ArrayBuffer);
      if (prim.index) seen.add(prim.index.buffer as ArrayBuffer);
    }
  }
  return [...seen];
}
