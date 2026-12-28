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
}

/** The structure a driver is built with, before any frame's params exist. */
export function initialNodeStructure({ effectPresence, quality, enableGodRays }: InitialStructureInput): NodePostStructure {
  return {
    bloom: effectPresence.bloom,
    ssao: effectPresence.ssao,
    godRays: godRaysAllowed({ effectPresence, quality, enableGodRays }),
    chromatic: effectPresence.chromaticAberration,
    aa: aaTierFor(quality),
  };
}

/**
 * Three's node RenderPipeline (epic #434 B2). Needs `loadNodePost()` to have
 * resolved; exported for the shader warm-up's warm frame (#576 A.3).
 *
 * Structure changes swap graphs inside one pipeline. The one thing that cannot
 * change there is the scene target's sample count (`msaa4` vs the other tiers),
 * so the driver commits the AA tier through a hysteresis latch and switches
 * pipelines when the committed tier crosses it. Both are kept once built, the
 * inactive one with its targets parked, so crossing back compiles nothing.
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
  const bySamples = new Map<number, NodePostPipeline>([[pipeline.samples, pipeline]]);

  return {
    apply(p) {
      const aa = aaLatch.update(p.aa);
      setDebugTap('postAaTier', aa);
      const structure = nodeStructureFor(p, aa);
      const samples = aaSceneSamples(aa);
      if (samples !== pipeline.samples) {
        pipeline.park();
        let next = bySamples.get(samples);
        if (!next) {
          next = mod.createNodePostPipeline(gl, scene, camera, structure);
          bySamples.set(samples, next);
        }
        pipeline = next;
        pipeline.setRenderScale(renderScale);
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
      for (const each of bySamples.values()) each.dispose();
      bySamples.clear();
    },
  };
}
