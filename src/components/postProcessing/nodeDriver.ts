import type * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import {
  aaSceneSamples,
  createAaTierLatch,
  godRaysAllowed,
  aaTierFor,
  type PostFrameParams,
  type PostQualityLevel,
} from './postFrameParams';
import type { EffectPresence } from '../../systems/settings/settingsDerive';
import { requireNodePost } from './nodePostLoader';
import { getScenePassOutputs, setScenePassOutputs } from '../../rendering/scenePassOutputs';
import { setDebugTap } from '../../debug/debugTaps';
import type { NodePostPipeline, NodePostStructure } from './nodePostPipeline';

/** What `PostProcessingPipeline` drives once per frame. */
export interface PostDriver {
  apply(params: PostFrameParams): void;
  setRenderScale(scale: number): void;
  render(): void;
  dispose(): void;
}

/** The graph structure a frame's params ask for; `aa` is the tier the driver has committed to. */
export function nodeStructureFor(p: PostFrameParams, aa = p.aa): NodePostStructure {
  return {
    bloom: p.bloom.enabled,
    ssao: p.ssao.enabled,
    godRays: p.godRays.allowed,
    chromatic: p.chromatic.enabled,
    aa,
  };
}

export interface InitialStructureInput {
  effectPresence: EffectPresence;
  quality: PostQualityLevel;
  enableGodRays: boolean;
  /** `temporalAaAllowed()`: this page may accumulate frames. */
  temporal: boolean;
}

/** The structure a driver is built with, before any frame's params exist. */
export function initialNodeStructure({
  effectPresence,
  quality,
  enableGodRays,
  temporal,
}: InitialStructureInput): NodePostStructure {
  return {
    bloom: effectPresence.bloom,
    ssao: effectPresence.ssao,
    godRays: godRaysAllowed({ effectPresence, quality, enableGodRays }),
    chromatic: effectPresence.chromaticAberration,
    aa: aaTierFor(quality, effectPresence.temporalAA && temporal),
  };
}

/**
 * Three's node RenderPipeline (epic #434 B2). Needs `loadNodePost()` to have
 * resolved; exported for the shader warm-up's warm frame (#576 A.3).
 *
 * Structure changes swap graphs inside one pipeline. What cannot change there is
 * the scene pass's own target: its sample count (`msaa4`) and whether it writes
 * motion (`traa`). So the driver commits the AA tier through a hysteresis latch and
 * switches pipelines when the committed tier needs another one. Each is kept once
 * built, the inactive ones with their targets parked, so crossing back compiles
 * nothing. A pipeline that writes motion serves `none` and `smaa` as well: once it
 * exists, an adaptive drop from High swaps the graph and keeps every scene program.
 */
export function createNodeDriver(
  gl: WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  initial: NodePostStructure,
): PostDriver {
  const mod = requireNodePost();
  const aaLatch = createAaTierLatch();
  aaLatch.update(initial.aa);
  let renderScale = 1;
  let pipeline: NodePostPipeline = mod.createNodePostPipeline(gl, scene, camera, initial);
  const built: NodePostPipeline[] = [pipeline];
  setScenePassOutputs(gl, pipeline.sceneOutputs);

  const pipelineFor = (structure: NodePostStructure): NodePostPipeline => {
    const samples = aaSceneSamples(structure.aa);
    const fits = built.filter((each) => each.samples === samples && (each.temporal || structure.aa !== 'traa'));
    const kept = fits.find((each) => each.temporal) ?? fits[0];
    if (kept) return kept;
    const made = mod.createNodePostPipeline(gl, scene, camera, structure);
    built.push(made);
    return made;
  };

  return {
    apply(p) {
      const aa = aaLatch.update(p.aa);
      setDebugTap('postAaTier', aa);
      const structure = nodeStructureFor(p, aa);
      const next = pipelineFor(structure);
      if (next !== pipeline) {
        pipeline.park();
        pipeline = next;
        pipeline.setRenderScale(renderScale);
        setScenePassOutputs(gl, pipeline.sceneOutputs);
      }
      pipeline.setStructure(structure);
      pipeline.update(p);
    },
    setRenderScale(scale) {
      renderScale = scale;
      pipeline.setRenderScale(scale);
    },
    render() {
      pipeline.render();
    },
    dispose() {
      // The warm-up's throwaway driver goes after the run's own has published its outputs.
      if (built.some((each) => each.sceneOutputs !== null && each.sceneOutputs === getScenePassOutputs(gl))) {
        setScenePassOutputs(gl, null);
      }
      for (const each of built) each.dispose();
      built.length = 0;
    },
  };
}
