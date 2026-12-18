/**
 * glbBuild — wrap a `ParsedGlb` (glbParse.ts) in three objects on the main thread (#597 B.1).
 *
 * The only work left here is allocation: one `BufferAttribute` view per parsed array (no copy),
 * one `BufferGeometry` per primitive, one `MeshStandardMaterial` per glTF material (plus its
 * vertex-colour variant), and the node tree. It mirrors what three's GLTFLoader builds for the
 * same file — linear base / emissive colour, opacity and alpha mode, `vertexColors` on a
 * geometry with COLOR_0, `flatShading` on one without normals, a one-primitive mesh *is* its
 * node, several become a group — so a pack decoded either way draws the same (glbParse.test.ts).
 */
import * as THREE from 'three';
import type { GlbMaterial, GlbNode, GlbPrimitive, ParsedGlb } from './glbParse';

function createMaterial(source: GlbMaterial | null, vertexColors: boolean, flatShading: boolean): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial();
  if (source) {
    material.name = source.name;
    material.color.setRGB(source.color[0], source.color[1], source.color[2], THREE.LinearSRGBColorSpace);
    material.opacity = source.color[3];
    material.metalness = source.metalness;
    material.roughness = source.roughness;
    material.emissive.setRGB(source.emissive[0], source.emissive[1], source.emissive[2], THREE.LinearSRGBColorSpace);
    if (source.doubleSided) material.side = THREE.DoubleSide;
    if (source.alphaMode === 'BLEND') {
      material.transparent = true;
      material.depthWrite = false;
    } else if (source.alphaMode === 'MASK') {
      material.alphaTest = source.alphaCutoff;
    }
  } else {
    // glTF's default material (what GLTFLoader uses for a primitive with none).
    material.metalness = 1;
    material.roughness = 1;
  }
  material.vertexColors = vertexColors;
  material.flatShading = flatShading;
  return material;
}

function geometryOf(prim: GlbPrimitive): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(prim.attributes)) {
    geometry.setAttribute(name, new THREE.BufferAttribute(attribute.array, attribute.itemSize, attribute.normalized));
  }
  if (prim.index) geometry.setIndex(new THREE.BufferAttribute(prim.index, 1));
  return geometry;
}

function applyTransform(object: THREE.Object3D, node: GlbNode): void {
  if (node.matrix) {
    object.applyMatrix4(new THREE.Matrix4().fromArray(node.matrix as number[]));
    return;
  }
  if (node.translation) object.position.fromArray(node.translation as number[]);
  if (node.rotation) object.quaternion.fromArray(node.rotation as number[]);
  if (node.scale) object.scale.fromArray(node.scale as number[]);
}

/**
 * One `Object3D` per level (`lod0` first), sharing materials across the levels. The objects
 * are detached roots with their own transforms, as AssetPack's `levelsOf` returns them.
 */
export function buildGlbLevels(parsed: ParsedGlb): THREE.Object3D[] {
  const materials = new Map<string, THREE.MeshStandardMaterial>();
  const materialFor = (prim: GlbPrimitive) => {
    const vertexColors = prim.attributes.color !== undefined;
    const flatShading = prim.attributes.normal === undefined;
    const key = `${prim.material}:${vertexColors ? 1 : 0}:${flatShading ? 1 : 0}`;
    let material = materials.get(key);
    if (!material) {
      material = createMaterial(parsed.materials[prim.material] ?? null, vertexColors, flatShading);
      materials.set(key, material);
    }
    return material;
  };

  const built = new Map<number, THREE.Object3D>();
  const build = (index: number): THREE.Object3D => {
    const node = parsed.nodes[index];
    if (!node) throw new Error(`glb build: no node ${index}`);
    let object: THREE.Object3D;
    const primitives = node.mesh?.primitives ?? [];
    if (primitives.length === 1) {
      const prim = primitives[0] as GlbPrimitive;
      object = new THREE.Mesh(geometryOf(prim), materialFor(prim));
    } else {
      object = new THREE.Group();
      for (const prim of primitives) {
        const mesh = new THREE.Mesh(geometryOf(prim), materialFor(prim));
        mesh.name = node.mesh?.name ?? '';
        object.add(mesh);
      }
    }
    object.name = node.name;
    applyTransform(object, node);
    for (const child of node.children) object.add(built.get(child) ?? build(child));
    built.set(index, object);
    return object;
  };
  return parsed.levels.map(build);
}
