/**
 * WaterfallParticlesCompute — a waterfall's spray as a GPU particle field (#595 A.1).
 *
 * The chute `particles.cpp` steps on the WASM heap (and `WaterfallParticles`
 * copies into instance matrices every frame) runs here as the one particle
 * kernel: every slot is filled once, falls, and re-enters at the top when it
 * leaves the bottom (`chute`). The CPU writes a handful of uniforms per frame;
 * there is no per-particle work and no instance-matrix upload, so the counts
 * are the GPU's (`waterfallFlow.ts`).
 *
 * Same frame as the CPU host: the group sits at −height/2, the chute spans
 * y ∈ [0, height] inside it. The droplets tumble about x, as the CPU path's
 * shared dummy rotation did, but each at its own steady rate.
 */
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useLOD } from '../../systems/lod/LODManager';
import { usePooledPointLights } from '../../rendering/sceneLightPool';
import type { ParticleGpu } from '../../rendering/compute/particleComputeGate';
import { createRng } from '../../math/random';
import type { WaterfallParticlesProps } from './types';
import {
  WATERFALL_GPU_CAPACITY,
  gpuWaterfallDensity,
  stepWaterfallFlow,
  waterfallTargetCounts,
  type WaterfallFlowState,
} from './waterfallFlow';

/** This host's visual stream: burst and chute seeds, reproducible run to run (#503 A). */
const random = createRng(0x5be3a1c7);

const SPRAY_LIGHT = { color: '#aaddff', distance: 20, decay: 2 } as const;
const DEPTH_Z = 5;
const ZERO_VELOCITY = { current: 0 } as const;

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

  const targetCounts = useMemo(
    () => waterfallTargetCounts(particleDensity, lodConfig?.maxParticles ?? 500, 'gpu'),
    [particleDensity, lodConfig],
  );

  // The whole chute at once, as initWaterfallParticles fills the SoA
  // (`createWaterfallSpray` in particleRecipes.ts); the seed is this host's stream.
  const spray = useMemo(
    () => gpu.recipes.createWaterfallSpray(WATERFALL_GPU_CAPACITY, { width, height, depth: DEPTH_Z, fanSpreadRad }, random()),
    [gpu, width, height, fanSpreadRad],
  );

  useEffect(() => () => spray.dispose(), [spray]);

  useFrame((state, delta) => {
    const flow = flowRef.current;
    stepWaterfallFlow(flow, targetCounts, playerVelocityRef.current, delta);
    const count = Math.min(WATERFALL_GPU_CAPACITY, Math.floor(flow.count));
    spray.step(gpu.renderer, delta, count, flow.fade);

    const group = groupRef.current;
    if (sprayLight && group) {
      group.getWorldPosition(sprayLight.position);
      // As bright as the CPU path's spray at this tier: its count / 300, not the GPU's denser one.
      const intensityScale = count / gpuWaterfallDensity(lodConfig?.maxParticles ?? 500) / 300;
      sprayLight.intensity = (2 + Math.sin(state.clock.elapsedTime * 10) * 0.5) * intensityScale * flow.fade;
    }
  });

  return (
    <group ref={groupRef} position={[0, -height / 2, 0]}>
      <primitive object={spray.mesh} />
    </group>
  );
}
