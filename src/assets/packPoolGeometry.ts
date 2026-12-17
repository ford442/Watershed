/**
 * packPoolGeometry — an authored prop as a drop-in for a pooled primitive (#597 D.1).
 *
 * The lazy half of the biome-pack runtime (biomePacks.ts is the entry-safe half).
 * `packGeometryUpgrade(prop)` is what `pooledPackUpgrade` delegates to:
 * once the prop's pack has landed (streamed ahead of the biome boundary, parsed on the sim
 * worker), `resolve(template)` returns the prop's lod0 as a geometry the pool can swap in
 * with nothing else changing:
 *   - baked: every mesh of the level with its node transform applied (the meshopt
 *     dequantisation scale / offset included), merged into one indexed geometry;
 *   - fitted: scaled uniformly and moved so its bounding box sits on the template's (same
 *     centre, same largest extent), so the placement matrices that sized the primitive size
 *     the prop the same — whatever origin or scale the source was authored at;
 *   - conformed: exactly the template's attributes, as Float32 with the template's item
 *     sizes — position / normal from the prop, `color` from its COLOR_0 (white without one),
 *     `uv` a box projection — and nothing else. The node material therefore sees the same
 *     vertex layout and reuses the program the primitive compiled: the swap costs no shader
 *     build, on any frame (`pnpm test:perf-trace`'s zero-recompile gate).
 * A prop whose pack failed keeps answering null: the primitive stays for the session.
 */
import * as THREE from 'three';
import type { PoolGeometryUpgrade } from '../rendering/instancing/instancePoolTypes';
import { getAsset, getAssetStatus, requestAsset, type AssetProp } from './AssetRegistry';

export { requestPackProps } from './AssetRegistry';

const _matrix = new THREE.Matrix4();
const _normalMatrix = new THREE.Matrix3();
const _v = new THREE.Vector3();

/** The level's meshes baked into one indexed geometry with Float32 position / normal / color. */
export function bakeLevel(level: THREE.Object3D): THREE.BufferGeometry {
  level.updateMatrixWorld(true);
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  level.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry;
    const position = g.getAttribute('position');
    if (!position) return;
    const normal = g.getAttribute('normal');
    const color = g.getAttribute('color');
    // Relative to the level root: the level itself is a detached root, so its matrixWorld is
    // its own transform, which a pool's instance matrix must not see twice — it does not:
    // the primitive had none, and the fit below re-centres the result anyway.
    _matrix.copy(mesh.matrixWorld);
    _normalMatrix.getNormalMatrix(_matrix);
    const base = positions.length / 3;
    for (let i = 0; i < position.count; i += 1) {
      _v.fromBufferAttribute(position, i).applyMatrix4(_matrix);
      positions.push(_v.x, _v.y, _v.z);
      if (normal) {
        _v.fromBufferAttribute(normal, i).applyMatrix3(_normalMatrix).normalize();
        normals.push(_v.x, _v.y, _v.z);
      }
      if (color) colors.push(color.getX(i), color.getY(i), color.getZ(i));
      else colors.push(1, 1, 1);
    }
    const index = g.getIndex();
    if (index) for (let i = 0; i < index.count; i += 1) indices.push(base + index.getX(i));
    else for (let i = 0; i < position.count; i += 1) indices.push(base + i);
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (normals.length === positions.length) out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  else out.computeVertexNormals();
  out.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  out.setIndex(positions.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(indices, 1) : new THREE.Uint16BufferAttribute(indices, 1));
  return out;
}

/** Scale + move `geometry` so its bounding box shares `template`'s centre and largest extent. */
export function fitToTemplate(geometry: THREE.BufferGeometry, template: THREE.BufferGeometry): void {
  geometry.computeBoundingBox();
  if (!template.boundingBox) template.computeBoundingBox();
  const from = geometry.boundingBox!;
  const to = template.boundingBox!;
  const fromSize = from.getSize(new THREE.Vector3());
  const toSize = to.getSize(new THREE.Vector3());
  const fromMax = Math.max(fromSize.x, fromSize.y, fromSize.z);
  const scale = fromMax > 0 ? Math.max(toSize.x, toSize.y, toSize.z) / fromMax : 1;
  const fromCentre = from.getCenter(new THREE.Vector3());
  const toCentre = to.getCenter(new THREE.Vector3());
  geometry.translate(-fromCentre.x, -fromCentre.y, -fromCentre.z);
  geometry.scale(scale, scale, scale);
  geometry.translate(toCentre.x, toCentre.y, toCentre.z);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}

/** `baked` with exactly `template`'s attributes (Float32, the template's item sizes). */
export function conformToTemplate(baked: THREE.BufferGeometry, template: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = new THREE.BufferGeometry();
  const count = baked.getAttribute('position').count;
  const position = baked.getAttribute('position');
  for (const [name, attribute] of Object.entries(template.attributes)) {
    const size = attribute.itemSize;
    const array = new Float32Array(count * size);
    const source =
      name === 'position' || name === 'normal' || name === 'color' ? (baked.getAttribute(name) as THREE.BufferAttribute | undefined) : undefined;
    for (let i = 0; i < count; i += 1) {
      for (let c = 0; c < size; c += 1) {
        let value: number;
        if (source && c < source.itemSize) value = source.getComponent(i, c);
        else if (name === 'uv' || name === 'uv1') {
          // Box projection: wraps the prop like the primitives' own UVs wrap theirs.
          value = c === 0 ? position.getX(i) + position.getZ(i) : position.getY(i);
        } else if (name === 'color' || name === 'tangent') value = 1;
        else value = 0;
        array[i * size + c] = value;
      }
    }
    out.setAttribute(name, new THREE.BufferAttribute(array, size));
  }
  const index = baked.getIndex();
  if (template.getIndex() && index) out.setIndex(index.clone());
  else if (index) return conformToTemplate(baked.toNonIndexed(), template);
  out.boundingBox = baked.boundingBox?.clone() ?? null;
  out.boundingSphere = baked.boundingSphere?.clone() ?? null;
  return out;
}

const upgrades = new Map<AssetProp, PoolGeometryUpgrade>();

/** The pool upgrade for `prop` (one per prop; requests its pack on first ask). */
export function packGeometryUpgrade(prop: AssetProp): PoolGeometryUpgrade {
  let upgrade = upgrades.get(prop);
  if (!upgrade) {
    let requested = false;
    upgrade = {
      id: prop,
      resolve(template) {
        if (!requested) {
          requested = true;
          requestAsset(prop);
        }
        if (getAssetStatus(prop) !== 'ready') return null;
        const level = getAsset(prop)?.levels[0];
        if (!level) return null;
        const baked = bakeLevel(level);
        fitToTemplate(baked, template);
        const conformed = conformToTemplate(baked, template);
        baked.dispose();
        conformed.name = prop;
        return conformed;
      },
    };
    upgrades.set(prop, upgrade);
  }
  return upgrade;
}

/** Test seam. */
export function resetPackGeometryUpgrades(): void {
  upgrades.clear();
}
