/**
 * previewWater.ts — what the live preview draws (#658 B): the water sheet over the SWE window and
 * the flood line's two ribbons, as buffers rewritten in place, and the sheet's node material.
 *
 * The sheet is one vertex per SWE cell, standing on the still sheet and lifted by η; its depth
 * rides along, so the shoreline is drawn where the solver has it (between cells), not at a mesh
 * edge. Foam and ripples come from the preview's own visual water field (#595 C, 256²).
 */
import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { Discard, Fn, attribute, clamp, float, mix, positionWorld, smoothstep, texture, uniform, varying, vec2, vec3, vec4 } from 'three/tsl';
import type { Node } from 'three/webgpu';
import { SWE_MEAN_DEPTH } from '../../systems/water/sweQuality';
import { PREVIEW_BANK_BED, PREVIEW_SWE_BUDGET, type PreviewSession } from './previewSession';

const { width: W, height: H, cellSize: DX } = PREVIEW_SWE_BUDGET;
/** Depth written on a cell with no river under it: below any waterline, so it is never drawn. */
const NO_WATER = -1;
/** Width of a flood-line ribbon, and how far over the water it floats (m). */
const RIBBON = 0.45;
const RIBBON_LIFT = 0.12;

export interface WaterFieldUniforms {
  /** Swapped each step for the texture the field last wrote. */
  setField(tex: THREE.Texture | null, originX: number, originZ: number, span: number): void;
}

/** @public — reached through the preview's lazy chunk. */
export function createPreviewWaterMaterial(): { material: MeshBasicNodeMaterial } & WaterFieldUniforms {
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  blank.needsUpdate = true;
  const field = texture(blank);
  const origin = uniform(new THREE.Vector2());
  const invSpan = uniform(0);
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  material.colorNode = Fn(() => {
    const depth = varying(attribute('waterDepth', 'float') as unknown as Node<'float'>);
    const at = positionWorld.xz.sub(origin).mul(invSpan);
    const texel = field.sample(vec2(at.x, at.y));
    const inside = smoothstep(float(0), float(0.03), at.x)
      .mul(smoothstep(float(0), float(0.03), at.y))
      .mul(smoothstep(float(0), float(0.03), float(1).sub(at.x)))
      .mul(smoothstep(float(0), float(0.03), float(1).sub(at.y)));
    const foam = clamp(texel.z.mul(inside), 0, 1);
    const ripple = texel.x.mul(inside).mul(1.5);
    const deep = mix(vec3(0.16, 0.52, 0.62), vec3(0.03, 0.2, 0.36), smoothstep(float(0.1), float(1.6), depth));
    const edge = float(1).sub(smoothstep(float(0.05), float(0.22), depth));
    const color = mix(deep.add(ripple), vec3(0.92, 0.97, 1), clamp(foam.mul(0.8).add(edge.mul(0.45)), 0, 1));
    return vec4(color, smoothstep(float(0.03), float(0.06), depth).mul(0.86));
  })();
  return {
    material,
    setField(tex, originX, originZ, span) {
      field.value = tex ?? blank;
      origin.value.set(originX, originZ);
      invSpan.value = tex && span > 0 ? 1 / span : 0;
    },
  };
}

/** Canyon drawn above the water (m): the shore a flood can reach, not the walls that would hide it. */
const FLOOR_CUT_HEIGHT = 7;

/** The canyon floor: plain rock, darker where it has been under water, cut off above the shore. */
export function createPreviewFloorMaterial(): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 1, side: THREE.DoubleSide });
  material.colorNode = Fn(() => {
    const height = varying(attribute('waterlineHeight', 'float') as unknown as Node<'float'>);
    Discard(height.greaterThan(FLOOR_CUT_HEIGHT));
    return vec4(mix(vec3(0.16, 0.15, 0.13), vec3(0.4, 0.37, 0.31), smoothstep(float(-1), float(2.5), height)), 1);
  })();
  return material;
}

/** The sheet: one vertex per cell, two triangles per quad. Heights are written by `writeSheet`. */
export function createSheetGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const index = new Uint16Array((W - 1) * (H - 1) * 6);
  let k = 0;
  for (let z = 0; z < H - 1; z += 1) {
    for (let x = 0; x < W - 1; x += 1) {
      const a = z * W + x;
      index[k++] = a;
      index[k++] = a + W;
      index[k++] = a + 1;
      index[k++] = a + 1;
      index[k++] = a + W;
      index[k++] = a + W + 1;
    }
  }
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  for (const [name, size] of [['position', 3], ['waterDepth', 1]] as const) {
    geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(W * H * size), size).setUsage(THREE.DynamicDrawUsage));
  }
  return geometry;
}

/** Lift the sheet to the field as it stands. A cell off the river keeps a finite place and no depth. */
export function writeSheet(geometry: THREE.BufferGeometry, session: PreviewSession): void {
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const depth = geometry.getAttribute('waterDepth') as THREE.BufferAttribute;
  const p = position.array as Float32Array;
  const d = depth.array as Float32Array;
  const { h, b } = session.stage;
  const { x: ox, z: oz } = session.origin;
  const { sheetY } = session;
  let rest = 0;
  for (let i = 0; i < sheetY.length; i += 1) {
    const y = sheetY[i]!;
    const covered = Number.isFinite(y);
    if (covered) rest = y;
    p[i * 3] = ox + (i % W) * DX;
    p[i * 3 + 1] = (covered ? y : rest) + (covered ? h[i]! : 0);
    p[i * 3 + 2] = oz + Math.floor(i / W) * DX;
    d[i] = covered && b[i]! < PREVIEW_BANK_BED ? SWE_MEAN_DEPTH + h[i]! - b[i]! : NO_WATER;
  }
  position.needsUpdate = true;
  depth.needsUpdate = true;
}

/** Two ribbons (left bank, right bank): two vertices per row each. */
export function createFloodGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(H * 4 * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array((H - 1) * 12), 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setDrawRange(0, 0);
  return geometry;
}

/** Draw the flood line where it now stands; a row the water never reached breaks the ribbon. */
export function writeFlood(geometry: THREE.BufferGeometry, session: PreviewSession): void {
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const p = position.array as Float32Array;
  const index = geometry.getIndex()!;
  const { floodLine, sheetY } = session;
  const { x: ox, z: oz } = session.origin;
  let k = 0;
  let previous = false;
  for (let row = 0; row < H; row += 1) {
    const left = floodLine.left[row]!;
    const right = floodLine.right[row]!;
    const mid = Math.round((left + right) / 2);
    const sheet = Number.isFinite(mid) ? sheetY[row * W + Math.min(W - 1, Math.max(0, mid))]! : NaN;
    const ok = Number.isFinite(sheet);
    const y = ok ? sheet + floodLine.eta[row]! + RIBBON_LIFT : 0;
    const v = row * 4;
    const xs = ok ? [ox + left * DX - RIBBON, ox + left * DX, ox + right * DX, ox + right * DX + RIBBON] : [0, 0, 0, 0];
    for (let i = 0; i < 4; i += 1) {
      p[(v + i) * 3] = xs[i]!;
      p[(v + i) * 3 + 1] = y;
      p[(v + i) * 3 + 2] = oz + row * DX;
    }
    if (ok && previous) {
      for (const a of [v - 4, v - 2]) {
        for (const i of [a, a + 4, a + 1, a + 1, a + 4, a + 5]) index.setX(k++, i);
      }
    }
    previous = ok;
  }
  geometry.setDrawRange(0, k);
  position.needsUpdate = true;
  index.needsUpdate = true;
}
