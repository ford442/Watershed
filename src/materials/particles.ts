/**
 * particles.ts — sized point particles on either material backend (#594 B.2).
 *
 * GLSL draws a particle layer as `THREE.Points`: one vertex per particle, and
 * the vertex shader writes `gl_PointSize`. Neither node backend can: WebGPU has
 * no point size, and three's WebGL2 node backend pins `gl_PointSize = 1.0`
 * (GLSLNodeBuilder) — so every sized particle on `?material=tsl` drew as one
 * invisible pixel (no rain, snow, splashes, stars or sun-shaft motes).
 *
 * On TSL a layer is therefore one quad drawn `count` times: an
 * `InstancedBufferGeometry` whose `position` is the quad's corners and whose
 * per-particle attributes keep their GLSL names as instanced attributes. The
 * particle centre, GLSL's `position`, moves to `PARTICLE_CENTER_ATTRIBUTE`.
 * A `PointsNodeMaterial` on anything that is not a `THREE.Points` takes three's
 * sprite path: the centre is projected and the quad expanded around it by
 * `sizeNode` pixels (`materials/tsl/pointSprites.ts`).
 *
 * Hosts build both through here and never touch `position` directly: they ask
 * `particleCenters()` for the per-particle centres, and update every other
 * attribute by name exactly as before. Phase E of #594 deletes the GLSL half.
 */
import * as THREE from 'three';
import type { MaterialBackend } from '../rendering/materialBackend';

/** The particle centre on the TSL geometry (`position` there is the quad). */
export const PARTICLE_CENTER_ATTRIBUTE = 'particleCenter';

/** The quad's corners, ±0.5 around the centre, as three's sprite path expects. */
const QUAD_CORNERS = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]);
const QUAD_UVS = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
const QUAD_INDEX = [0, 1, 2, 0, 2, 3];

/**
 * A particle layer's geometry. `attributes.position` holds one centre per
 * particle (itemSize 3) and sets the particle count; every other entry is a
 * per-particle attribute. The arrays are used as given, not copied.
 */
export function createParticleGeometry(
  backend: MaterialBackend,
  attributes: Record<string, THREE.BufferAttribute>,
): THREE.BufferGeometry {
  const centers = attributes['position'];
  if (!centers || centers.itemSize !== 3) {
    throw new Error('[particles] a particle layer needs a `position` attribute with itemSize 3');
  }

  if (backend === 'glsl') {
    const geometry = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(attributes)) geometry.setAttribute(name, attribute);
    return geometry;
  }

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(QUAD_CORNERS, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(QUAD_UVS, 2));
  geometry.setIndex(QUAD_INDEX);
  for (const [name, attribute] of Object.entries(attributes)) {
    const instanced = new THREE.InstancedBufferAttribute(attribute.array, attribute.itemSize, attribute.normalized);
    instanced.setUsage(attribute.usage);
    geometry.setAttribute(name === 'position' ? PARTICLE_CENTER_ATTRIBUTE : name, instanced);
  }
  geometry.instanceCount = centers.count;
  return geometry;
}

/**
 * The bare instanced quad: `instanceCount` sprites whose per-particle data
 * comes from somewhere other than geometry attributes — the GPU particle
 * field's storage planes (`rendering/compute/particleDraw.ts`, #595 A.1).
 */
export function createSpriteQuadGeometry(instanceCount: number): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(QUAD_CORNERS, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(QUAD_UVS, 2));
  geometry.setIndex(QUAD_INDEX);
  geometry.instanceCount = instanceCount;
  return geometry;
}

/** The per-particle centres, whichever backend built the geometry. */
export function particleCenters(geometry: THREE.BufferGeometry): THREE.BufferAttribute {
  const attribute = geometry.getAttribute(
    (geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry ? PARTICLE_CENTER_ATTRIBUTE : 'position',
  );
  return attribute as THREE.BufferAttribute;
}

/**
 * The object that draws a particle layer: `THREE.Points` on GLSL, a mesh over
 * the instanced quad on TSL. Particle layers follow the camera or fill the sky,
 * so neither is frustum-culled (the TSL bounds would be the quad's anyway).
 */
export function createParticleObject(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
): THREE.Points | THREE.Mesh {
  const object = (geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry
    ? new THREE.Mesh(geometry, material)
    : new THREE.Points(geometry, material);
  object.frustumCulled = false;
  return object;
}
