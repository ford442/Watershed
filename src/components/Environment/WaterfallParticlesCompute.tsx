/**
 * WaterfallParticlesCompute — a waterfall's spray as a GPU particle field (#595 A.1).
 *
 * The chute runs as the one particle kernel: every slot is filled once, falls,
 * and re-enters at the top when it leaves the bottom (`chute`). The CPU writes
 * a handful of uniforms per frame; there is no per-particle work and no
 * instance-matrix upload, so the counts are the GPU's (`waterfallFlow.ts`).
 *
 * Frame: the group sits at −height/2, the chute spans y ∈ [0, height] inside
 * it. The droplets tumble about x, each at its own steady rate.
 *
 * On High / Ultra with native WebGPU the chute is the sheet (#595 C, B.1):
 * 20 000 slots, 24–34× the base counts, smaller droplets. The sheet drifts
 * with a share of the river's velocity at its lip — the SWE frame the visual
 * water field is forced by.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useLOD } from '../../systems/lod/LODManager';
import { useKeyedResources } from '../../hooks/useKeyedResources';
import { usePooledPointLights } from '../../rendering/sceneLightPool';
import type { ParticleGpu } from '../../rendering/compute/particleComputeGate';
import { createRng } from '../../math/random';
import { traceCounter, traceName } from '../../debug/trace/traceProbe';
import { getSWEHeightFieldSnapshot } from '../../systems/water/SWEHeightField';
import { meanSweFlow, sampleSweFlowBits } from '../../rendering/compute/waterFieldCore';
import type { WaterfallParticlesProps } from './types';
import {
  gpuWaterfallDensity,
  stepWaterfallFlow,
  waterfallCapacity,
  waterfallDropletScale,
  waterfallTargetCounts,
  type WaterfallFlowState,
} from './waterfallFlow';

/** This host's visual stream: burst and chute seeds, reproducible run to run (#503 A). */
const random = createRng(0x5be3a1c7);

/** Droplets in flight, for the perf trace's waterfall pose (verification/perf_trace_waterfall.mjs). */
const DROPLETS_COUNTER = traceName('waterfall droplets');
const SPRAY_LIGHT = { color: '#aaddff', distance: 20, decay: 2 } as const;
const DEPTH_Z = 5;
const ZERO_VELOCITY = { current: 0 } as const;
/**
 * Share of the lip's flow the sheet drifts with, and the cap on it (m/s): the
 * full river velocity would carry the bottom of a 25 m drop metres past the
 * authored impact zone.
 */
const DRIFT_SHARE = 0.35;
const DRIFT_MAX = 2;
/** Drift easing rate (1/s): a sample that jumps (the SWE window reaching the lip) eases in. */
const DRIFT_EASE = 2;

const _lip = new THREE.Vector3();
const _flow = new THREE.Vector3();
const _invQuat = new THREE.Quaternion();

interface Props extends WaterfallParticlesProps {
  gpu: ParticleGpu;
}

export default function WaterfallParticlesCompute({
  gpu,
  count: baseCount = 300,
  width = 15,
  height = 25,
  playerVelocityRef = ZERO_VELOCITY,
  particleDensity = 1.0,
  fanAngle = 0,
}: Props) {
  const fanSpreadRad = (fanAngle * Math.PI) / 180;
  const { config: lodConfig } = useLOD();
  const groupRef = useRef<THREE.Group>(null);
  const [sprayLight] = usePooledPointLights(1, SPRAY_LIGHT);
  const flowRef = useRef<WaterfallFlowState>({ count: baseCount, fade: 1.0 });

  const maxParticles = lodConfig?.maxParticles ?? 500;
  const native = gpu.nativeWebGPU;
  const capacity = waterfallCapacity(maxParticles, native);
  const density = gpuWaterfallDensity(maxParticles, native);
  const targetCounts = useMemo(
    () => waterfallTargetCounts(particleDensity, maxParticles, native),
    [particleDensity, maxParticles, native],
  );
  const driftRef = useRef({ x: 0, z: 0 });

  // The whole chute at once
  // (`createWaterfallSpray` in particleRecipes.ts); the seed is this host's stream.
  // One per field size: a preset change keeps what is already compiled (#668 B).
  const createSpray = useCallback(
    () => gpu.recipes.createWaterfallSpray(capacity, { width, height, depth: DEPTH_Z, fanSpreadRad }, random()),
    [gpu, capacity, width, height, fanSpreadRad],
  );
  const spray = useKeyedResources(gpu, `${capacity}:${width}:${height}:${fanSpreadRad}`, createSpray);

  useEffect(() => {
    spray.setDropletScale(waterfallDropletScale(density));
  }, [spray, density]);

  useFrame((state, delta) => {
    const flow = flowRef.current;
    stepWaterfallFlow(flow, targetCounts, playerVelocityRef.current, delta);
    const count = Math.min(capacity, Math.floor(flow.count));
    const group = groupRef.current;
    const drift = driftRef.current;
    if (group instanceof THREE.Object3D) easeDrift(group, height, drift, delta);
    spray.step(gpu.renderer, delta, count, flow.fade, drift);
    traceCounter(DROPLETS_COUNTER, count);

    if (sprayLight && group) {
      group.getWorldPosition(sprayLight.position);
      // Brightness follows the base count / 300 at this tier, not the GPU's denser one.
      const intensityScale = count / density / 300;
      sprayLight.intensity = (2 + Math.sin(state.clock.elapsedTime * 10) * 0.5) * intensityScale * flow.fade;
    }
  });

  return (
    <group ref={groupRef} position={[0, -height / 2, 0]}>
      <primitive object={spray.mesh} />
    </group>
  );
}

/**
 * Ease `drift` (the chute's field-local x / z drift) toward a share of the
 * river's flow at the lip: the SWE velocity there when the SWE window covers
 * it, else the window's mean flow (the river upstream of the lip). Both come
 * from the frame the water field is forced by; no GPU readback.
 */
function easeDrift(group: THREE.Object3D, height: number, drift: { x: number; z: number }, delta: number): void {
  const swe = getSWEHeightFieldSnapshot();
  let targetX = 0;
  let targetZ = 0;
  if (swe.enabled && swe.flowTexture) {
    const bits = swe.flowTexture.image.data as Uint16Array;
    group.localToWorld(_lip.set(0, height, 0));
    const at = sampleSweFlowBits(bits, swe, _lip.x, _lip.z) ?? meanSweFlow(bits, swe.width * swe.height);
    group.getWorldQuaternion(_invQuat).invert();
    _flow.set(at.x, 0, at.z).applyQuaternion(_invQuat).multiplyScalar(DRIFT_SHARE);
    const len = Math.hypot(_flow.x, _flow.z);
    const cap = len > DRIFT_MAX ? DRIFT_MAX / len : 1;
    targetX = _flow.x * cap;
    targetZ = _flow.z * cap;
  }
  const k = 1 - Math.exp(-DRIFT_EASE * Math.max(0, delta));
  drift.x += (targetX - drift.x) * k;
  drift.z += (targetZ - drift.z) * k;
}
