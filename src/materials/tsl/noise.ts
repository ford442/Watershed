/**
 * LIVE under the `?material=tsl` backend (#256 path A) — no longer dormant.
 *
 * Reached through the material hosts (src/materials/{river,canyon}/…), which are
 * what the scene calls; nothing constructs this directly. The default `glsl`
 * backend never loads this module. See docs/reference/RENDERER_CONTRACT.md.
 */

import {
  Fn,
  float,
  vec2,
  sin,
  dot,
  fract,
  floor,
  mix,
} from 'three/tsl';
import type { Vec2Node } from './nodeTypes';

/** fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453) */
export const hash2 = Fn(([p]: [Vec2Node]) => {
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
});

/** Value noise on a 2D grid. */
export const valueNoise = Fn(([p]: [Vec2Node]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3).sub(f.mul(2)));
  const a = mix(hash2(i), hash2(i.add(vec2(1, 0))), u.x);
  const b = mix(hash2(i.add(vec2(0, 1))), hash2(i.add(vec2(1, 1))), u.x);
  return mix(a, b, u.y);
});

/** 2-octave FBM (RiverShader fbm2). */
export const fbm2 = Fn(([p]: [Vec2Node]) => {
  const n0 = valueNoise(p);
  const n1 = valueNoise(p.mul(2));
  return n0.mul(0.5).add(n1.mul(0.25));
});

/** 4-octave FBM (CanyonMaterial fbm). */
export const fbm4 = Fn(([p]: [Vec2Node]) => {
  const n0 = valueNoise(p);
  const n1 = valueNoise(p.mul(2));
  const n2 = valueNoise(p.mul(4));
  const n3 = valueNoise(p.mul(8));
  return n0.mul(0.5).add(n1.mul(0.25)).add(n2.mul(0.125)).add(n3.mul(0.0625));
});

/** 5-octave FBM (CLOUD_FRAGMENT fbm: p *= 2, a *= 0.5). */
export const fbm5 = Fn(([p]: [Vec2Node]) => {
  return valueNoise(p)
      .mul(0.5)
      .add(valueNoise(p.mul(2)).mul(0.25))
      .add(valueNoise(p.mul(4)).mul(0.125))
      .add(valueNoise(p.mul(8)).mul(0.0625))
      .add(valueNoise(p.mul(16)).mul(0.03125));
});

/** Organic moss variation (RiverShader riverNoise). */
export const riverNoise = Fn(([p]: [Vec2Node]) => {
  return sin(p.x.mul(3)).mul(sin(p.y.mul(3))).mul(0.5).add(0.5);
});
