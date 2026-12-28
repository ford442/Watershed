/**
 * readWaterNode — the "read the water" overlay (#659 C.3): the tongue, the eddy lines and the
 * eddies tinted onto the water from the surface field. Thresholds are readWater.ts's (the HUD
 * chip reads the same). Each state has its own pattern as well as its colour — chevrons pointing
 * downstream, a solid line, dots — so it reads without colour vision. Off unless the assist is on.
 */
import { abs, float, fract, length, max, mix, smoothstep, step, vec2 } from 'three/tsl';
import { READ_WATER } from '../../systems/water/readWater';
import type { FloatNode, Vec2Node, Vec3Node, Vec4Node } from '../tsl/nodeTypes';
import { nd, type WaterUniformNodes } from './waterNodeUniforms';

/** How strongly a full reading tints the water. */
const TINT = 0.7;

export function readWaterOverlay(
  u: WaterUniformNodes,
  col: Vec3Node,
  at: { worldXZ: Vec2Node; sweUv: Vec2Node; sweFlow: Vec4Node; mask: FloatNode },
): Vec3Node {
  const { worldXZ, sweUv, sweFlow } = at;
  const time = nd(u.time);
  const reach = float(READ_WATER.REACH).div(nd(u.sweCellSize)).div(nd(u.sweGridSize));
  const map = nd(u.sweFlowMap);
  const speedAt = (dx: number, dz: number) => length(map.sample(sweUv.add(vec2(reach.x.mul(dx), reach.y.mul(dz)))).xy);
  const east = speedAt(1, 0);
  const west = speedAt(-1, 0);
  const south = speedAt(0, 1);
  const north = speedAt(0, -1);
  const near = max(max(east, west), max(south, north));
  const gradient = length(vec2(east.sub(west), south.sub(north))).div(READ_WATER.REACH * 2);

  const line = smoothstep(float(READ_WATER.LINE_LO), float(READ_WATER.LINE_HI), gradient);
  const clear = float(1).sub(line);
  const eddy = float(1)
    .sub(smoothstep(float(READ_WATER.SLACK_LO), float(READ_WATER.SLACK_HI), sweFlow.y.negate()))
    .mul(smoothstep(float(READ_WATER.NEAR_LO), float(READ_WATER.NEAR_HI), near))
    .mul(clear);
  const tongue = smoothstep(float(READ_WATER.TONGUE_LO), float(READ_WATER.TONGUE_HI), length(sweFlow.xy)).mul(clear);

  // Chevrons sliding downstream (−Z) for the tongue, dots for an eddy, the line left solid.
  const chevron = step(
    float(0.6),
    fract(worldXZ.y.add(time.mul(1.5)).mul(0.45).add(abs(fract(worldXZ.x.mul(0.5)).sub(0.5)))),
  );
  const dots = float(1).sub(step(float(0.28), length(fract(worldXZ.mul(1.1)).sub(0.5))));

  const tongueWeight = tongue.mul(chevron);
  const eddyWeight = eddy.mul(dots);
  const tint = mix(
    mix(mix(col, nd(u.readWaterTongue).rgb, tongueWeight), nd(u.readWaterEddy).rgb, eddyWeight),
    nd(u.readWaterLine).rgb,
    line,
  );
  const wet = step(float(READ_WATER.DRY), sweFlow.z);
  return mix(col, tint, at.mask.mul(wet).mul(step(float(0.5), nd(u.readWater))).mul(TINT));
}
