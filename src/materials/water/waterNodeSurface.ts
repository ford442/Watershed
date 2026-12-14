/**
 * waterNodeSurface — the vertex-stage surface solve of the TSL water material
 * (WaterNodeMaterial split): displacement field, SWE sampler and window mask,
 * flow bias, and the varyings the fragment stage reads (#399 phase A).
 */

import {
  Fn,
  abs,
  cameraPosition,
  clamp,
  cos,
  cross,
  dot,
  float,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  normalize,
  positionGeometry,
  sin,
  smoothstep,
  step,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { WATER_SHADER } from '../../constants/game';
import { waterFbm3 as fbm3 } from '../tsl/waterNoise';
import type { Vec2Node } from '../tsl/nodeTypes';
import { nd, type WaterUniformNodes } from './waterNodeUniforms';

/**
 * Displacement field — port of `getDisplacement()` in FlowingWater.tsx.
 * `p` is local XZ, `fb` the flow bias.
 */
function buildDisplacement(u: WaterUniformNodes) {
  const time = nd(u.time);
  const flowSpeed = nd(u.flowSpeed);
  const isPond = nd(u.isPond);
  const weatherRipple = nd(u.weatherRipple);
  const vehiclePos = nd(u.vehiclePos);
  const vehicleVelocity = nd(u.vehicleVelocity);

  return Fn(([p, fb]: [Vec2Node, Vec2Node]) => {
    const effFlow = flowSpeed;
    const scale = float(WATER_SHADER.DISPLACEMENT_STRENGTH)
      .mul(float(0.6).add(effFlow.mul(0.4)))
      .mul(mix(float(1), float(WATER_SHADER.POND_CALM_MULTIPLIER * 0.5), isPond));

    const d1 = normalize(vec2(fb.x.mul(0.3), float(-1)));
    const swell1 = sin(dot(p, d1).mul(0.4).add(time.mul(effFlow).mul(0.8))).mul(0.6);

    const d2 = normalize(vec2(fb.x.mul(0.5).add(0.2), float(-1)));
    const swell2 = sin(
      dot(p, d2).mul(0.55).add(time.mul(effFlow).mul(1.1)).add(1.57),
    ).mul(0.4);

    const detail = fbm3(
      p.mul(1.5).add(vec2(time.mul(effFlow).mul(0.2), time.mul(effFlow).mul(-0.3))),
    ).mul(0.25);

    const choppiness = clamp(effFlow.sub(0.8), float(0), float(2.5));
    const chop = fbm3(
      p.mul(4).add(vec2(time.mul(effFlow).mul(-0.6), time.mul(effFlow).mul(0.45))),
    )
      .mul(0.18)
      .mul(choppiness)
      .mul(mix(float(1), float(WATER_SHADER.POND_CALM_MULTIPLIER * 0.3), isPond));

    const ripple = sin(p.x.mul(8 * WATER_SHADER.RIPPLE_SCALE).add(time.mul(4)))
      .mul(cos(p.y.mul(7.5 * WATER_SHADER.RIPPLE_SCALE).add(time.mul(3.5))))
      .mul(weatherRipple)
      .mul(0.08);

    const pondRipple = sin(length(p.sub(vehiclePos.xz)).mul(1.4).sub(time.mul(1.5)))
      .mul(0.04)
      .mul(isPond);

    const distToVehicle = length(p.sub(vehiclePos.xz));
    const vehicleProx = float(1).sub(smoothstep(float(0), float(9), distToVehicle));
    const velLen = length(vehicleVelocity);
    const vehicleTurb = fbm3(p.mul(3).add(vec2(time.mul(1.7), time.mul(-1.3))))
      .mul(vehicleProx)
      .mul(clamp(velLen, float(0), float(45)))
      .mul(0.012);

    return swell1
      .add(swell2)
      .add(detail)
      .add(chop)
      .add(ripple)
      .add(pondRipple)
      .mul(scale)
      .add(vehicleTurb);
  });
}

/** Port of `sampleSWEDisplacement()` — branchless, bounds handled by masks. */
function buildSweSampler(u: WaterUniformNodes) {
  const sweOrigin = nd(u.sweOrigin);
  const sweCellSize = nd(u.sweCellSize);
  const sweGridSize = nd(u.sweGridSize);
  const sweMeanDepth = nd(u.sweMeanDepth);
  const sweDisplacementScale = nd(u.sweDisplacementScale);
  const sweEnabled = nd(u.sweEnabled);
  const sweHeightMap = nd(u.sweHeightMap);

  return Fn(([worldXZ]: [Vec2Node]) => {
    const gridSpan = sweGridSize.mul(sweCellSize);
    const local = worldXZ.sub(sweOrigin).div(gridSpan);

    // Outside [0,1] the test becomes a 0/1 mask, so the fragment stays branchless.
    const inside = step(float(0), local.x)
      .mul(step(local.x, float(1)))
      .mul(step(float(0), local.y))
      .mul(step(local.y, float(1)));

    // `.sample()` rebinds the sampler coordinate (r172 renamed it from `.uv()`).
    const h = sweHeightMap.sample(clamp(local, vec2(0, 0), vec2(1, 1))).r;

    return h
      .sub(sweMeanDepth)
      .mul(sweDisplacementScale)
      .mul(inside)
      .mul(step(float(0.5), sweEnabled));
  });
}

/**
 * Port of `sweWindowMask()` — 1 well inside the SWE window, feathering to 0 over
 * SWE_WINDOW_FEATHER_CELLS at its border; 0 when SWE is off (low) or outside the grid.
 */
export function buildSweWindowMask(u: WaterUniformNodes) {
  const sweOrigin = nd(u.sweOrigin);
  const sweCellSize = nd(u.sweCellSize);
  const sweGridSize = nd(u.sweGridSize);
  const sweEnabled = nd(u.sweEnabled);

  return Fn(([worldXZ]: [Vec2Node]) => {
    const gridSpan = sweGridSize.mul(sweCellSize);
    const edgeDist = min(worldXZ.sub(sweOrigin), sweOrigin.add(gridSpan).sub(worldXZ)).div(
      sweCellSize,
    );
    return smoothstep(
      float(0),
      float(WATER_SHADER.SWE_WINDOW_FEATHER_CELLS),
      min(edgeDist.x, edgeDist.y),
    ).mul(step(float(0.5), sweEnabled));
  });
}

/**
 * Flow bias — a build-time variant keyed on whether a flow map was supplied.
 * Without a flow map both stages fall back to the same `vec2(sin(time*0.1), -1)`.
 */
export function buildFlowBias(u: WaterUniformNodes, useFlowMap: boolean) {
  if (!useFlowMap) {
    return vec2(sin(nd(u.time).mul(0.1)), float(-1));
  }
  return nd(u.flowMap).sample(uv().mul(0.5)).rg.mul(2).sub(1);
}

/**
 * Camera-height turbulence (visual brief C.1): 0–1, as 1 / (camera height above
 * this vertex's undisplaced surface), clamped at NEAR_TURB_HEIGHT, faded with
 * horizontal distance from the camera and scaled by the `nearSurfaceTurbulence`
 * gain (0 under reduced motion). Per vertex and segment-relative: the river
 * descends hundreds of metres, so no world-Y water level is involved.
 */
function nearSurfaceTurbulence(u: WaterUniformNodes, worldPosVertex: ReturnType<typeof vec3>) {
  const gain = nd(u.nearSurfaceTurbulence);
  const above = max(cameraPosition.y.sub(worldPosVertex.y), float(0.05));
  const nearness = clamp(float(WATER_SHADER.NEAR_TURB_HEIGHT).div(above), float(0), float(1));
  const horizontal = length(cameraPosition.xz.sub(worldPosVertex.xz));
  const reach = float(1).sub(
    smoothstep(float(WATER_SHADER.NEAR_TURB_REACH_IN), float(WATER_SHADER.NEAR_TURB_REACH_OUT), horizontal),
  );
  return nearness.mul(reach).mul(gain);
}

/**
 * Vertex-stage surface solve. Everything here is evaluated once per vertex and
 * interpolated — the fragment stage reads the varyings, never the field.
 */
export function buildSurfaceVaryings(u: WaterUniformNodes, flowBias: Vec2Node) {
  const displacement = buildDisplacement(u);
  const sweSample = buildSweSampler(u);
  const sweWindowMask = buildSweWindowMask(u);
  const time = nd(u.time);
  const flowSpeed = nd(u.flowSpeed);

  // Displacement is taken in LOCAL XZ and the SWE field in WORLD XZ, both from
  // the undisplaced vertex — `positionGeometry`, not the already-assigned
  // `positionLocal`, so the sample sites cannot drift with the displacement.
  const localXZ = positionGeometry.xz;
  const worldPosVertex = modelWorldMatrix.mul(vec4(positionGeometry, float(1))).xyz;
  const worldXZVertex = worldPosVertex.xz;

  // Inside the SWE window the solver owns the large wave; analytic chop stays as fine detail
  // on top, scaled down (center and all four normal taps, so slopes stay consistent).
  const turbulence = nearSurfaceTurbulence(u, worldPosVertex as unknown as ReturnType<typeof vec3>);
  const analyticScale = mix(
    float(1),
    float(WATER_SHADER.SWE_ANALYTIC_SCALE),
    sweWindowMask(worldXZVertex),
  ).mul(float(1).add(turbulence.mul(WATER_SHADER.NEAR_TURB_AMPLITUDE)));
  const sampleAt = (offset: Vec2Node) =>
    displacement(localXZ.add(offset), flowBias)
      .mul(analyticScale)
      .add(sweSample(worldXZVertex.add(offset)));

  // --- surface normal from the displacement gradient (4-sample cross) ---
  const h = float(0.08);
  const dCenter = sampleAt(vec2(0, 0));
  const dL = sampleAt(vec2(h.negate(), float(0)));
  const dR = sampleAt(vec2(h, float(0)));
  const dD = sampleAt(vec2(float(0), h.negate()));
  const dU = sampleAt(vec2(float(0), h));
  const tangentX = normalize(vec3(h.mul(2), dR.sub(dL), float(0)));
  const tangentZ = normalize(vec3(float(0), dU.sub(dD), h.mul(2)));
  const surfaceNormal = normalize(cross(tangentZ, tangentX));

  // vCurrent — swell magnitude, in local XZ.
  const scale = float(WATER_SHADER.DISPLACEMENT_STRENGTH).mul(
    float(0.6).add(flowSpeed.mul(0.4)),
  );
  const c1 = normalize(vec2(flowBias.x.mul(0.3), float(-1)));
  const s1 = sin(dot(localXZ, c1).mul(0.4).add(time.mul(flowSpeed).mul(0.8))).mul(0.6);
  const c2 = normalize(vec2(flowBias.x.mul(0.5).add(0.2), float(-1)));
  const s2 = sin(dot(localXZ, c2).mul(0.55).add(time.mul(flowSpeed).mul(1.1)).add(1.57)).mul(0.4);
  const current = clamp(abs(s1).add(abs(s2)).mul(scale), float(0), float(1));

  return {
    /** Total Y displacement at this vertex — drives `positionNode`. */
    displacedY: dCenter,
    vNormal: varying(surfaceNormal, 'vWaterNormal'),
    vWave: varying(clamp(dCenter.mul(2).add(0.5), float(0), float(1)), 'vWaterWave'),
    vCurrent: varying(current, 'vWaterCurrent'),
    /** Camera-height turbulence 0–1 — the foam reads it. */
    vTurbulence: varying(turbulence, 'vWaterTurbulence'),
    /** Undisplaced world position, (`vWorldPos`). */
    vWorldPos: varying(worldPosVertex, 'vWaterWorldPos'),
    vViewDir: varying(normalize(cameraPosition.sub(worldPosVertex)), 'vWaterViewDir'),
  };
}

export type SurfaceVaryings = ReturnType<typeof buildSurfaceVaryings>;
