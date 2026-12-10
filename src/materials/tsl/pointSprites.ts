/**
 * pointSprites.ts — the TSL half of `materials/particles.ts` (#594 B.2).
 *
 * A `PointsNodeMaterial` drawn on the instanced quad (not a `THREE.Points`)
 * takes three's sprite path: `positionNode` is the particle centre, and the
 * quad is expanded around its projection by `sizeNode` pixels. These helpers
 * write a particle's point size there:
 *
 * - `sizeAttenuation` off — every particle material does its own
 *   `size * (K / -mvPosition.z)`, against a constant, not three's half-height.
 * - divided by the DPR — three multiplies `sizeNode` by `screenDPR`;
 *   the sizes here are in framebuffer pixels.
 *
 * `uv()` on the quad is the point coord (y flipped, which every
 * particle fragment here is symmetric in).
 */
import { attribute, modelViewMatrix, screenDPR, vec4 } from 'three/tsl';
import type { Node, PointsNodeMaterial } from 'three/webgpu';
import { PARTICLE_CENTER_ATTRIBUTE } from '../particles';

/** The particle centre — the layer's per-particle `position`. */
export function particleCenter(): Node<'vec3'> {
  return attribute<'vec3'>(PARTICLE_CENTER_ATTRIBUTE, 'vec3');
}

/** `-mvPosition.z` of a point in the object's space. */
export function viewDepth(position: Node<'vec3'>): Node<'float'> {
  return modelViewMatrix.mul(vec4(position, 1)).z.negate();
}

/**
 * Draw the material's particles at `center`, `pixels` framebuffer pixels
 * across — the node twin of `gl_Position` + `gl_PointSize = pixels`.
 */
export function placePointSprite(material: PointsNodeMaterial, center: Node<'vec3'>, pixels: Node<'float'>): void {
  material.positionNode = center;
  material.sizeNode = pixels.div(screenDPR);
  material.sizeAttenuation = false;
}
