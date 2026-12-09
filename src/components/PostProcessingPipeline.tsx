import { useMemo, useRef, useEffect, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { useLOD } from '../systems/lod/LODManager';
import { useBiomeId, useBiomeTimeOfDay } from '../systems/biome/BiomeSystem';
import { useSunPosition } from '../systems/lighting/SunPositionSystem';
import { useGameStore, useRenderScale } from '../systems/GameState';
import { effectsForLODQuality } from '../systems/settings/settingsDerive';
import type { VehicleRigidBodyRef } from '../experience/types';
import type { WebGPURenderer } from 'three/webgpu';
import {
  aaTierFor,
  computePostFrameParams,
  godRaysAllowed,
  createPostSmoothedState,
  type PostQualityLevel,
  type PostTuning,
} from './postProcessing/postFrameParams';
import { getComfort } from '../systems/settings/comfortRuntime';
import { createComposerDriver, type PostDriver } from './postProcessing/composerDriver';
import { createNodeDriver } from './postProcessing/nodeDriver';
import { gameEvents } from '../systems/events/GameEvents';
import type { NodePostStructure } from './postProcessing/nodePostPipeline';
import { smaaPassModule, ssaoPassModule } from './postProcessing/composerPassModules';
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
 * PostProcessingPipeline — one post stack per renderer, never two.
 *
 * - `THREE.WebGLRenderer` (default GLSL product path): three's output effects
 *   (`renderer.setEffects`, HalfFloat output buffer).
 * - Node `WebGPURenderer` (`?material=tsl`, WebGL2 or native WebGPU backend):
 *   three's node `RenderPipeline`, built in `postProcessing/nodePostPipeline.ts`.
 *
 * Both drivers read the same per-frame parameters (`computePostFrameParams`),
 * so the two paths render the same post set from the same inputs.
 *
 * Renders from a priority-1 `useFrame`, so R3F skips its default gl.render().
 * If no driver can be built, the frame falls back to a plain scene render
 * rather than presenting nothing.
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

  // Listen for weather changes — desaturates and softens the scene under
  // overcast/storm, and tightens the vignette for stormy drama.

  // Initial node-graph structure only; later changes rebuild in place via
  // setStructure, so they must not recreate the driver.
  const initialStructure = useRef<NodePostStructure>({
    bloom: effectPresence.bloom,
    ssao: effectPresence.ssao,
    godRays: godRaysAllowed({ effectPresence, quality, enableGodRays: config.enableGodRays }),
    chromatic: effectPresence.chromaticAberration,
    aa: aaTierFor(quality) === 'none' ? 'none' : 'smaa',
  });

  // Construction size only — the JSM driver follows later CSS-size and DPR
  // changes through setSize (three resizes each target's depth texture to match
  // on the next bind), so a resize never rebuilds it. The node driver sizes
  // itself from the renderer.
  const constructionSize = useRef({ width: size.width, height: size.height });

  // Start fetching the preset-gated passes at mount, a frame ahead of the first apply() that
  // builds them. Only the GLSL composer uses them; the node pipeline has its own SSAO/SMAA.
  const wantsSsao = effectPresence.ssao;
  const wantsSmaa = aaTierFor(quality) === 'smaa';
  useEffect(() => {
    if (isNodeRenderer(gl)) return;
    if (wantsSsao) void ssaoPassModule.load().catch(() => {});
    if (wantsSmaa) void smaaPassModule.load().catch(() => {});
  }, [gl, wantsSsao, wantsSmaa]);

  // tuning seeds construction only; per-frame values flow through apply(). Read
  // through a ref so a tuning change does not rebuild the driver, while a rebuild
  // (new gl / scene / camera) still seeds from the tuning of that render.
  const tuningRef = useRef(tuning);
  tuningRef.current = tuning;
  const driver = useMemo((): PostDriver | null => {
    if (!gl || !scene || !camera) return null;
    if (isNodeRenderer(gl)) {
      return createNodeDriver(gl, scene, camera, initialStructure.current);
    }
    const { width, height } = constructionSize.current;
    return createComposerDriver(gl, scene, camera, width, height, tuningRef.current);
  }, [gl, scene, camera]);

  // Follow CSS size and the stable DPR ceiling. Render scale changes the active
  // scene viewport and never resizes the renderer-owned post targets.
  const dpr = useThree((s) => s.viewport.dpr);
  useEffect(() => {
    if (!driver) return;
    driver.setSize(size.width, size.height, dpr);
  }, [size.width, size.height, dpr, driver]);

  useEffect(() => () => driver?.dispose(), [driver]);

  // Main render loop — priority 1 tells R3F to skip default gl.render()
  useFrame((state, delta) => {
    if (!driver) {
      const traced = traceStart();
      gl.render(scene, camera);
      traceEnd(RENDER_SPAN, traced);
      return;
    }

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

