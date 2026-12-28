/** Linear HDR ↔ 0–1 by the brightest channel, so hue is kept and one glint cannot own an average (#669 A). */
import { float, max } from 'three/tsl';
import type { FloatNode, Vec3Node } from '../../../materials/tsl/nodeTypes';

/** Half-float ceiling. */
export const HDR_MAX = 65000;

export const peak = (c: Vec3Node): FloatNode => max(c.x, max(c.y, c.z));
export const compressHdr = (c: Vec3Node): Vec3Node => c.div(peak(c).add(1));
export const expandHdr = (c: Vec3Node): Vec3Node => c.div(max(float(1).sub(peak(c)), 1 / HDR_MAX));
