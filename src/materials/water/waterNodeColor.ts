/**
 * waterNodeColor — the fragment graph of the TSL water material
 * (WaterNodeMaterial split): foam, depth tint, fresnel, caustics, planar
 * reflection, specular, god rays and alpha, all from the WATER_SHADER constants.
 */

import {
  abs,
  cameraProjectionMatrix,
  cameraViewMatrix,
  clamp,
  dot,
  float,
  length,
  max,
  min,
  mix,
  normalize,
  pow,
  reflect,
  sin,
  smoothstep,
  step,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { WATER_SHADER } from '../../constants/game';
import { SWE_DRY_DEPTH } from '../../systems/water/sampleSWEFlow';
import { waterFbm2 as fbm2, waterFbm3 as fbm3 } from '../tsl/waterNoise';
import type { Vec2Node } from '../tsl/nodeTypes';
import { nd, type WaterUniformNodes } from './waterNodeUniforms';
import { buildSweWindowMask, type SurfaceVaryings } from './waterNodeSurface';
import { readWaterOverlay } from './readWaterNode';

export function buildColorNode(
  u: WaterUniformNodes,
  surface: SurfaceVaryings,
  flowBias: Vec2Node,
) {
  const time = nd(u.time);
  const flowSpeed = nd(u.flowSpeed);
  const isPond = nd(u.isPond);
  const wetness = nd(u.wetness);
  const slushiness = nd(u.slushiness);
  const timeOfDay = nd(u.timeOfDay);
  const bioLuminescence = nd(u.bioLuminescence);
  const vortexCenter = nd(u.vortexCenter);
  const vortexRadius = nd(u.vortexRadius);
  const vortexIntensity = nd(u.vortexIntensity);

  const worldPos = surface.vWorldPos;
  const worldXZ = worldPos.xz;

  // --- simulated surface field (the sweFlowMap block) ---
  // RGBA = (u, w, depth, div). Cell (i, j) is centred at origin + (i, j) * cellSize, hence
  // the half-texel shift. Sampled unconditionally and gated by sweMask.
  const sweWindowMask = buildSweWindowMask(u);
  const sweMask = sweWindowMask(worldXZ);
  const sweUv = worldXZ.sub(nd(u.sweOrigin)).div(nd(u.sweCellSize)).add(0.5).div(nd(u.sweGridSize));
  const sweFlow = nd(u.sweFlowMap).sample(clamp(sweUv, vec2(0, 0), vec2(1, 1)));
  const sweSpeed = length(sweFlow.xy);
  const sweWet = step(float(SWE_DRY_DEPTH), sweFlow.z);

  // Streak axis: simulated velocity once it clears a small threshold in wet water, else the
  // authored downstream (0, -1). blend = 0 reduces streakP to worldXZ exactly. Only the axis
  // follows the flow; the scroll sense is unchanged from the analytic shader.
  const streakBlend = smoothstep(
    float(WATER_SHADER.SWE_STREAK_MIN_SPEED),
    float(WATER_SHADER.SWE_STREAK_FULL_SPEED),
    sweSpeed,
  )
    .mul(smoothstep(float(0), float(WATER_SHADER.SWE_WET_BAND), sweFlow.z))
    .mul(sweMask);
  const streakDirRaw = mix(vec2(0, -1), sweFlow.xy.div(max(sweSpeed, float(0.0001))), streakBlend);
  const streakDir = streakDirRaw.div(max(length(streakDirRaw), float(0.0001)));
  const streakP = vec2(
    dot(worldXZ, vec2(streakDir.y.negate(), streakDir.x)),
    dot(worldXZ, streakDir).negate(),
  );

  // --- visual water field (#595 C): (h, h_prev, foam, spray) on a fine camera window ---
  // Texel (i, j) is centred at origin + (i, j) * cellSize, as the SWE's. The fine height's
  // gradient perturbs the normal (chop round rocks, rain rings); its advected foam replaces
  // the fbm foam below. fieldMask is 0 off the window and while no field runs (Low).
  const fieldCell = nd(u.fieldCellSize);
  const fieldN = nd(u.fieldGridSize);
  const fieldLocal = worldXZ.sub(nd(u.fieldOrigin)).div(fieldCell);
  const fieldLast = fieldN.sub(1);
  const fieldEdge = min(
    min(fieldLocal.x, fieldLocal.y),
    min(fieldLast.sub(fieldLocal.x), fieldLast.sub(fieldLocal.y)),
  );
  const fieldMask = smoothstep(float(0), float(WATER_SHADER.FIELD_WINDOW_FEATHER_CELLS), fieldEdge).mul(
    step(float(0.5), nd(u.fieldEnabled)),
  );
  const fieldUv = clamp(fieldLocal.add(0.5).div(fieldN), vec2(0, 0), vec2(1, 1));
  const fieldTexel = float(1).div(fieldN);
  const fieldMap = nd(u.fieldMap);
  const fieldHere = fieldMap.sample(fieldUv);
  const fieldH = (dx: number, dz: number) =>
    fieldMap.sample(fieldUv.add(vec2(fieldTexel.mul(dx), fieldTexel.mul(dz)))).x;
  const fieldSlopeScale = float(WATER_SHADER.FIELD_NORMAL_STRENGTH).div(fieldCell.mul(2)).mul(fieldMask);
  const fieldTilt = vec3(
    fieldH(-1, 0).sub(fieldH(1, 0)).mul(fieldSlopeScale),
    float(0),
    fieldH(0, -1).sub(fieldH(0, 1)).mul(fieldSlopeScale),
  );

  const normalN = normalize(normalize(surface.vNormal).add(fieldTilt));
  const viewDirN = normalize(surface.vViewDir);
  const wave = surface.vWave;
  const current = surface.vCurrent;

  // --- vortex swirl ---
  const vortexDelta = worldXZ.sub(vortexCenter.xz);
  const vortexDist = length(vortexDelta);
  const vortexMask = float(1)
    .sub(smoothstep(float(0), max(vortexRadius, float(0.01)), vortexDist))
    .mul(vortexIntensity);
  const vortexTangent = normalize(vec2(vortexDelta.y.negate(), vortexDelta.x).add(0.0001));
  const vortexUvOffset = vortexTangent.mul(time).mul(flowSpeed).mul(0.12).mul(vortexMask);

  // --- scrolling foam streaks ---
  const rapidsBoost = max(float(1), flowSpeed.div(WATER_SHADER.RAPIDS_FOAM_SPEED_MULT));
  const streakUv = streakP
    .mul(vec2(0.15, 0.6))
    .mul(WATER_SHADER.FLOW_INFLUENCE)
    .add(
      vec2(
        time.mul(flowSpeed).mul(0.05).mul(flowBias.x).mul(rapidsBoost),
        time.mul(flowSpeed).mul(-0.15).mul(rapidsBoost),
      ),
    )
    .add(vortexUvOffset);
  const streakNoise = fbm3(streakUv);
  const streakUv2 = streakP
    .mul(vec2(0.12, 0.5))
    .mul(WATER_SHADER.FLOW_INFLUENCE)
    .add(
      vec2(
        time.mul(flowSpeed).mul(-0.04).mul(rapidsBoost),
        time.mul(flowSpeed).mul(-0.19).mul(rapidsBoost),
      ),
    )
    .add(vortexUvOffset.mul(0.7));
  const streakNoise2 = fbm2(streakUv2);
  const foamStreakBase = smoothstep(
    float(0.45),
    float(0.75),
    max(streakNoise, streakNoise2.mul(0.85)),
  ).mul(WATER_SHADER.FOAM_INTENSITY);
  const foamStreakVortex = vortexMask.mul(
    smoothstep(float(0.15), float(0.55), vortexDist.div(max(vortexRadius, float(0.01)))).mul(0.45),
  );

  // --- edge foam ---
  const edgeDist = abs(uv().x.sub(0.5));
  const normalSteep = float(1).sub(abs(dot(normalN, vec3(0, 1, 0))));
  // Clumped (visual brief C.2): a slow, low-frequency mask gathers the bank foam
  // into rafts and lanes instead of an even band.
  const edgeClump = smoothstep(
    float(0.3),
    float(0.7),
    fbm2(
      worldXZ
        .mul(WATER_SHADER.EDGE_FOAM_CLUMP_SCALE)
        .add(vec2(time.mul(flowSpeed).mul(0.02), time.mul(flowSpeed).mul(-0.06))),
    ),
  );
  const edgeClumpGain = float(1 - WATER_SHADER.EDGE_FOAM_CLUMP_CONTRAST * 0.5).add(
    edgeClump.mul(WATER_SHADER.EDGE_FOAM_CLUMP_CONTRAST),
  );
  const meshEdgeFoam = smoothstep(float(WATER_SHADER.EDGE_FOAM_WIDTH), float(0), edgeDist)
    .mul(WATER_SHADER.EDGE_FOAM_DENSITY)
    .mul(edgeClumpGain)
    .mul(float(0.6).add(streakNoise.mul(0.4)))
    .mul(float(1).add(normalSteep.mul(3.5)))
    .mul(float(1).add(rapidsBoost.sub(1).mul(0.5)));
  // Inside the SWE window the bank line is the solver's wet/dry contour; the mesh-edge mask
  // stays as the far-field fallback (sweMask = 0 outside / on low).
  const sweBank = float(1).sub(smoothstep(float(0), float(WATER_SHADER.SWE_WET_BAND), sweFlow.z));
  const sweBankFoam = sweBank
    .mul(WATER_SHADER.EDGE_FOAM_DENSITY)
    .mul(edgeClumpGain)
    .mul(float(0.6).add(streakNoise.mul(0.4)))
    .mul(WATER_SHADER.FOAM_INTENSITY)
    .mul(float(1).add(rapidsBoost.sub(1).mul(0.5)));
  const edgeFoamBase = mix(meshEdgeFoam, sweBankFoam, sweMask);

  // --- standing eddy foam + bubble lines ---
  const eddyMask = fbm3(worldXZ.mul(0.09).add(vec2(7.3, -2.1)));
  const eddyFoamBase = smoothstep(float(0.5), float(0.68), eddyMask)
    .mul(float(1).sub(current))
    .mul(WATER_SHADER.EDDY_FOAM_INTENSITY);
  const bubbleUv = worldXZ
    .mul(vec2(1.4, 0.35))
    .add(vec2(time.mul(flowSpeed).mul(0.12), time.mul(flowSpeed).mul(-0.07)));
  const bubbleLinesBase = smoothstep(float(0.93), float(0.985), fbm2(bubbleUv)).mul(
    float(0.5).add(eddyMask.mul(0.5)),
  );

  // Glassy pond/delta water suppresses the rough-water foam terms.
  const pondCalm = mix(float(1), float(WATER_SHADER.POND_CALM_MULTIPLIER), isPond);
  const foamStreak = foamStreakBase.mul(pondCalm);
  const foamVortex = foamStreakVortex.mul(pondCalm);
  // Inside the field window its own bank foam advects off the contour, so the static band thins.
  const edgeFoam = edgeFoamBase
    .mul(mix(float(1), float(0.6), isPond))
    .mul(mix(float(1), float(WATER_SHADER.FIELD_BANK_KEEP), fieldMask.mul(sweMask)));
  const eddyFoam = eddyFoamBase.mul(pondCalm);
  const bubbleLines = bubbleLinesBase.mul(pondCalm);
  // Hydraulic-jump foam: positive horizontal divergence of the simulated velocity.
  const jumpFoam = smoothstep(
    float(WATER_SHADER.SWE_JUMP_DIV_LO),
    float(WATER_SHADER.SWE_JUMP_DIV_HI),
    sweFlow.w,
  )
    .mul(sweWet)
    .mul(sweMask)
    .mul(WATER_SHADER.SWE_JUMP_FOAM_INTENSITY)
    .mul(float(0.6).add(streakNoise.mul(0.4)))
    .mul(WATER_SHADER.FOAM_INTENSITY)
    .mul(pondCalm);

  // --- vehicle wake ---
  const vehiclePos = nd(u.vehiclePos);
  const vehicleVelocity = nd(u.vehicleVelocity);
  const toVehicle = vehiclePos.sub(worldPos);
  const velLen = length(vehicleVelocity);
  const velDir = mix(
    vec3(0, 0, -1),
    normalize(vehicleVelocity.add(0.00001)),
    step(float(0.001), velLen),
  );
  const behind = dot(toVehicle, velDir.negate());
  const sideways = length(toVehicle.add(velDir.mul(behind)));
  const wakeMask = smoothstep(float(WATER_SHADER.WAKE_WIDTH), float(0), sideways)
    .mul(smoothstep(float(WATER_SHADER.WAKE_LENGTH), float(0), behind))
    .mul(smoothstep(float(0), float(1), behind));
  const wakeFoam = wakeMask
    .mul(float(0.4).add(streakNoise.mul(0.3)))
    .mul(WATER_SHADER.FOAM_INTENSITY)
    .mul(pondCalm);
  const wakeDisplacement = wakeMask.mul(wave).mul(0.15);

  // Field foam (advected, decaying, piled up where the flow converges) replaces the fbm
  // body foam inside the window; the streak noise only breaks up its edge.
  const fieldFoam = fieldHere.z
    .mul(WATER_SHADER.FIELD_FOAM_INTENSITY)
    .mul(float(0.75).add(streakNoise.mul(0.25)))
    .mul(pondCalm);
  const bodyFoam = mix(foamStreak.add(eddyFoam).add(bubbleLines).add(jumpFoam), fieldFoam, fieldMask);

  // Camera-height turbulence (C.1): the water right under a low camera churns whiter.
  const turbulenceFoam = float(1).add(surface.vTurbulence.mul(WATER_SHADER.NEAR_TURB_FOAM).mul(pondCalm));
  const foam = clamp(
    clamp(bodyFoam.add(foamVortex).add(edgeFoam).add(wakeFoam).mul(turbulenceFoam), float(0), float(1)).mul(
      float(1).add(slushiness.mul(0.85)),
    ),
    float(0),
    float(1),
  );

  // --- base water color ---
  const depthFactor = clamp(float(1).sub(edgeDist.mul(2)), float(0), float(1));
  const shallow = float(1).sub(depthFactor);
  const waterColor = nd(u.waterColor);
  const deepColor = nd(u.deepColor);
  const foamColor = nd(u.foamColor);
  const edgeHighlight = nd(u.edgeHighlight);
  const baseWater = mix(waterColor, deepColor, depthFactor.mul(float(0.45).add(current.mul(0.18))));

  let fresnel = pow(float(1).sub(clamp(dot(normalN, viewDirN), float(0), float(1))), float(2.5));
  fresnel = fresnel.mul(float(1).add(wetness.mul(WATER_SHADER.WETNESS_REFLECT_BOOST)));
  fresnel = mix(fresnel, pow(fresnel, float(0.5)), isPond);

  // --- caustics (refraction-warped dual fbm) ---
  const viewAngle = clamp(dot(normalN, viewDirN), float(0), float(1));
  const refractOffset = normalN.xz.mul(float(1).sub(viewAngle)).mul(1.6);
  const causticsUv1 = worldXZ
    .mul(0.4)
    .add(refractOffset)
    .add(vec2(time.mul(flowSpeed).mul(0.1), time.mul(flowSpeed).mul(-0.2)));
  const causticsUv2 = worldXZ
    .mul(0.35)
    .add(refractOffset)
    .add(vec2(time.mul(flowSpeed).mul(-0.15), time.mul(flowSpeed).mul(0.1)));
  const causticsVal = fbm2(causticsUv1)
    .add(fbm2(causticsUv2))
    .mul(WATER_SHADER.CAUSTICS_BRIGHTNESS)
    .mul(float(0.4).add(shallow.mul(1.6)));
  const litWater = baseWater.add(edgeHighlight.mul(causticsVal).mul(0.18).mul(depthFactor));

  let col = mix(litWater, foamColor, foam);

  // --- planar reflection from the WaterReflection RT ---
  // The sample UV comes from re-projecting the interpolated world position, which
  // avoids depending on framebuffer-origin conventions that differ between the
  // WebGL2 and native WebGPU backends.
  const reflectionTexture = nd(u.reflectionTexture);
  const reflectionScale = nd(u.reflectionScale);
  const reflectionStrength = nd(u.reflectionStrength);
  const clipPos = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(worldPos, float(1)));
  const screenUv = clipPos.xy.div(max(clipPos.w, float(0.0001))).mul(0.5).add(0.5);
  // The mirror camera's image is flipped left/right (rendering/planarMirror.ts).
  const reflectionUv = vec2(float(1).sub(screenUv.x), screenUv.y).add(normalN.xz.mul(0.015));
  const reflection = reflectionTexture.sample(
    clamp(
      reflectionUv.mul(reflectionScale),
      vec2(0.001, 0.001),
      vec2(max(float(0.001), reflectionScale.sub(0.001))),
    ),
  ).rgb;
  // Strength already scales the mix, so no branch is needed.
  const reflectionMix = fresnel
    .mul(reflectionStrength)
    .mul(float(1).sub(foam.mul(0.55)))
    .mul(step(float(0.001), reflectionStrength));
  col = mix(col, reflection, reflectionMix);

  col = mix(col, edgeHighlight, fresnel.mul(0.22));
  col = col.add(vec3(wakeDisplacement, wakeDisplacement, wakeDisplacement));

  // --- sun/moon specular catch-light ---
  const sunWorldPos = nd(u.sunWorldPos);
  const sunDirN = normalize(sunWorldPos.sub(worldPos));
  const reflectDir = reflect(viewDirN.negate(), normalN);
  const specAngle = max(dot(reflectDir, sunDirN), float(0));
  const specShininess = mix(
    float(WATER_SHADER.SPECULAR_SHININESS),
    float(WATER_SHADER.SPECULAR_SHININESS * 3),
    isPond,
  );
  const specular = pow(specAngle, specShininess).mul(float(1).sub(foam.mul(0.6)));
  col = col.add(
    vec3(1.0, 0.96, 0.85)
      .mul(specular)
      .mul(float(0.7).add(wetness.mul(0.3)))
      .mul(mix(float(1), float(1.6), isPond)),
  );

  // --- weather wetness, glint, bioluminescence, god rays, night dim ---
  col = col.mul(float(1).sub(wetness.mul(WATER_SHADER.WETNESS_DARKEN)));

  const glint = smoothstep(float(0.78), float(0.98), wave)
    .mul(float(0.2).add(current.mul(0.25)))
    .add(streakNoise.mul(float(0.05).add(current.mul(0.12))));
  col = col.add(vec3(glint, glint, glint));

  const bioGlow = bioLuminescence
    .mul(float(1).sub(depthFactor))
    .mul(float(0.6).add(sin(time.mul(3)).mul(0.4)));
  col = col.add(vec3(0.3, 0.8, 1.0).mul(bioGlow).mul(1.8));

  // Canyon god rays: two shifted fbm layers multiplied into tight beams, faded
  // toward the banks so the shafts read as entering from the canyon top-center.
  const sunDir = nd(u.sunDir);
  const godRayStrength = nd(u.godRayStrength);
  const sunXZ = normalize(sunDir.xz.add(vec2(0.001, 0.001)));
  const shaftUv1 = worldXZ.mul(0.055).add(sunXZ.mul(time).mul(0.018));
  const shaftUv2 = worldXZ
    .mul(0.038)
    .sub(sunXZ.mul(time).mul(0.012))
    .add(vec2(0.63, 1.17));
  const shaftPattern = smoothstep(float(0.52), float(0.84), fbm2(shaftUv1)).mul(
    smoothstep(float(0.48), float(0.8), fbm2(shaftUv2)),
  );
  const lateralFade = float(1).sub(smoothstep(float(0), float(10), abs(worldPos.x)));
  col = col.add(
    vec3(1.0, 0.93, 0.72)
      .mul(shaftPattern)
      .mul(godRayStrength)
      .mul(lateralFade)
      .mul(float(1).sub(foam.mul(0.65)))
      .mul(step(float(0.001), godRayStrength)),
  );

  col = col.mul(float(1).sub(timeOfDay.mul(0.4)));
  // The "read the water" assist, over the dimmed water so night does not hide it.
  col = readWaterOverlay(u, col, { worldXZ, sweUv, sweFlow, mask: sweMask });

  const alpha = clamp(
    float(0.7)
      .add(wave.mul(0.1))
      .add(foam.mul(0.08))
      .add(current.mul(0.06))
      .add(slushiness.mul(0.06)),
    float(0.62),
    float(0.96),
  );

  return vec4(col, alpha);
}
