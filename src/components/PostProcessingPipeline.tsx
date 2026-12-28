import { useMemo, useRef, useEffect, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { useLOD } from '../systems/lod/LODManager';
import { useBiomeId, useBiomeTimeOfDay } from '../systems/biome/BiomeSystem';
import { useSunPosition } from '../systems/lighting/SunPositionSystem';
import { useGameStore } from '../systems/GameState';
import { useRenderScale } from '../systems/session/sessionStore';
import { effectsForLODQuality } from '../systems/settings/settingsDerive';
import type { VehicleRigidBodyRef } from '../experience/types';
import type { WebGPURenderer } from 'three/webgpu';
import {
  computePostFrameParams,
  createPostSmoothedState,
  type PostQualityLevel,
  type PostTuning,
} from './postProcessing/postFrameParams';
import { getComfort } from '../systems/settings/comfortRuntime';
import { createNodeDriver, initialNodeStructure, type PostDriver } from './postProcessing/nodeDriver';
import { temporalAaAllowed } from './postProcessing/temporal/temporalGate';
import { gameEvents } from '../systems/events/GameEvents';
import type { NodePostStructure } from './postProcessing/nodePostPipeline';
import { traceEnd, traceName, traceStart } from '../debug/trace/traceProbe';

/** `renderer.render` with the post chain, per frame (#559 D); the passes nest inside. */
const RENDER_SPAN = traceName('render');

interface PostProcessingPipelineProps {
  quality?: PostQualityLevel;
  vehicleRef?: RefObject<VehicleRigidBodyRef | null>;
  isTightCanyon?: boolean;
  waterfallIntensity?: number;
  bloomIntensity?: number;
  bloomThreshold?: number;
  bloomSmoothing?: number;
  bloomRadius?: number;
  vignetteOffset?: number;
  vignetteDarkness?: number;
  chromaticBaseOffset?: number;
  chromaticMaxOffset?: number;
}

function isNodeRenderer(gl: unknown): gl is WebGPURenderer {
  return (gl as { isWebGPURenderer?: boolean } | null)?.isWebGPURenderer === true;
}

/**
 * PostProcessingPipeline — the one post stack: three's node `RenderPipeline`,
 * built in `postProcessing/nodePostPipeline.ts`, driven by the per-frame
 * parameters of `computePostFrameParams`.
 *
 * Renders from a priority-1 `useFrame`, so R3F skips its default gl.render().
 * Needs the node renderer (`createGameRenderer` builds nothing else) with
 * `loadNodePost()` resolved.
 */
export function PostProcessingPipeline({
  quality = 'high',
  vehicleRef,
  isTightCanyon = false,
  waterfallIntensity = 0,

  bloomIntensity = 0.5,
  bloomThreshold = 0.8,
  bloomRadius = 0.5,

  vignetteOffset = 0.35,
  vignetteDarkness = 0.5,

  chromaticBaseOffset = 0.001,
  chromaticMaxOffset = 0.002,
}: PostProcessingPipelineProps) {
  const { gl, scene, camera, size } = useThree();
  if (!isNodeRenderer(gl)) throw new Error('[Post] PostProcessingPipeline needs the node renderer (WebGPURenderer).');
  const renderScale = useRenderScale();
  const { config } = useLOD();
  const timeOfDay = useBiomeTimeOfDay();
  const biomeId = useBiomeId();
  const { sunWorldPosition } = useSunPosition();
  // From the *effective* quality (the adaptive LOD's, passed in as `quality`),
  // like the AA tier — not the settings preset. An adaptive High → Medium drop
  // under load must shed SSAO (a full extra scene render) too.
  const effectPresence = useMemo(() => effectsForLODQuality(quality), [quality]);

  const tuning: PostTuning = useMemo(
    () => ({
      bloomIntensity,
      bloomThreshold,
      bloomRadius,
      vignetteOffset,
      vignetteDarkness,
      chromaticBaseOffset,
      chromaticMaxOffset,
    }),
    [bloomIntensity, bloomThreshold, bloomRadius, vignetteOffset, vignetteDarkness, chromaticBaseOffset, chromaticMaxOffset],
  );

  const smoothed = useRef(createPostSmoothedState(tuning));
  const boostRef = useRef({ active: 0, intensity: 0 });
  const weatherType = useGameStore((s) => s.weather.type);

  // Listen for boost events
  useEffect(() => {
    return gameEvents.on('boost-triggered', ({ duration, intensity }) => {
      boostRef.current.active = duration;
      boostRef.current.intensity = intensity;
    });
  }, []);

  // Initial node-graph structure only; later changes rebuild in place via
  // the driver, so they must not recreate it.
  const initialStructure = useRef<NodePostStructure>(
    initialNodeStructure({ effectPresence, quality, enableGodRays: config.enableGodRays, temporal: temporalAaAllowed() }),
  );

  const driver = useMemo((): PostDriver => createNodeDriver(gl, scene, camera, initialStructure.current), [gl, scene, camera]);

  useEffect(() => () => driver.dispose(), [driver]);

  // Main render loop — priority 1 tells R3F to skip default gl.render()
  useFrame((state, delta) => {
    // Decay boost
    boostRef.current.active = Math.max(0, boostRef.current.active - delta * 1.2);

    // Read velocity from vehicle RigidBody — guard NaN
    const bodyVel = vehicleRef?.current?.linvel?.();
    let velocity = 0;
    if (bodyVel && isFinite(bodyVel.x) && isFinite(bodyVel.z)) {
      velocity = Math.sqrt(bodyVel.x * bodyVel.x + bodyVel.z * bodyVel.z);
    }

    const gameState = useGameStore.getState();
    const params = computePostFrameParams(
      {
        delta,
        elapsed: state.clock.elapsedTime,
        velocity,
        waterfallIntensity,
        isTightCanyon,
        biomeId,
        weatherType,
        timeOfDay,
        sunWorldPosition,
        camera,
        quality,
        enableGodRays: config.enableGodRays,
        volumetricSamples: config.volumetricSamples,
        effectPresence,
        temporal: temporalAaAllowed(),
        isRunner: gameState.vehicleType === 'runner',
        sprintStamina: gameState.sprintStamina,
        boostActive: boostRef.current.active,
        boostIntensity: boostRef.current.intensity,
        aspectRatio: size.width / Math.max(1, size.height),
      },
      tuning,
      smoothed.current,
      getComfort(),
    );

    driver.setRenderScale(renderScale);
    driver.apply(params);
    const traced = traceStart();
    driver.render();
    traceEnd(RENDER_SPAN, traced);
  }, 1);

  return null;
}

