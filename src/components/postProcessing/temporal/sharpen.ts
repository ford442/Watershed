/**
 * sharpen — contrast-adaptive sharpening after an upscale (#669 A): AMD's RCAS
 * (FidelityFX FSR 1), five taps in a cross, each pixel's lobe limited by its own
 * neighbourhood so an edge cannot ring.
 *
 * three ships this as `SharpenNode`, with a render target and a pass of its own,
 * and the raw FSR limiter, whose `(1 − max) / (4·min − 4)` is 0 / 0 on a white
 * neighbourhood (HLSL's `max` drops the NaN; GLSL and WGSL do not promise to).
 * This is an expression inside the pass that is drawing anyway.
 */
import { Fn, If, float, max, min, sqrt, vec3 } from 'three/tsl';
import type { FloatNode, Vec3Node } from '../../../materials/tsl/nodeTypes';
import { compressHdr, expandHdr } from './hdrRange';

/** FSR's limit on the negative lobe: past it the filter's denominator nears zero. */
const RCAS_LIMIT = 0.25 - 1 / 16;

/** RCAS works on a display-like 0–1 curve; the scene here is linear HDR. */
const encode = (c: Vec3Node): Vec3Node => sqrt(compressHdr(max(c, vec3(0))));
const decode = (c: Vec3Node): Vec3Node => expandHdr(c.mul(c));

/**
 * Linear HDR `center`, sharpened by its four neighbours one output pixel away.
 * `strength` 0 returns `center` bit for bit and reads no neighbour.
 */
export const sharpenScene = (
  center: Vec3Node,
  neighbour: (dx: number, dy: number) => Vec3Node,
  strength: FloatNode,
): Vec3Node =>
  Fn((): Vec3Node => {
    const result = vec3(center).toVar();
    If(strength.greaterThan(0), () => {
      const c = encode(result).toVar();
      const n = encode(neighbour(0, -1)).toVar();
      const w = encode(neighbour(-1, 0)).toVar();
      const e = encode(neighbour(1, 0)).toVar();
      const s = encode(neighbour(0, 1)).toVar();
      const low = min(min(n, w), min(e, s)).toVar();
      const high = max(max(n, w), max(e, s)).toVar();
      const hitLow = min(low, c).div(max(high.mul(4), vec3(1e-4)));
      const hitHigh = max(vec3(1).sub(max(high, c)), vec3(0)).div(min(low.mul(4).sub(4), vec3(-1e-4)));
      const lobes = max(hitLow.negate(), hitHigh).toVar();
      const lobe = max(float(-RCAS_LIMIT), min(max(lobes.x, max(lobes.y, lobes.z)), 0)).mul(strength).toVar();
      const sharp = n.add(w).add(e).add(s).mul(lobe).add(c).div(lobe.mul(4).add(1));
      result.assign(decode(max(sharp, vec3(0))));
    });
    return result;
  })();
