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
 * Structure changes rebuild the output node in place. The one thing that cannot
 * change in place is the scene target's sample count (`msaa4` vs the other
 * tiers), so the driver commits the AA tier through a hysteresis latch and builds
 * a fresh pipeline when the committed tier crosses it.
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

  return {
    apply(p) {
      const aa = aaLatch.update(p.aa);
      const structure = nodeStructureFor(p, aa);
      if (aaSceneSamples(aa) !== pipeline.samples) {
        pipeline.dispose();
        pipeline = mod.createNodePostPipeline(gl, scene, camera, structure);
        pipeline.setRenderScale(renderScale);
      } else {
        pipeline.setStructure(structure);
      }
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
      pipeline.dispose();
    },
  };
}
