import type * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import type { PostFrameParams } from './postFrameParams';
import { getLoadedNodePost } from './nodePostLoader';
import type { NodePostPipeline, NodePostStructure } from './nodePostPipeline';
import type { PostDriver } from './composerDriver';

export function nodeStructureFor(p: PostFrameParams): NodePostStructure {
  return {
    bloom: p.bloom.enabled,
    ssao: p.ssao.enabled,
    godRays: p.godRays.allowed,
    chromatic: p.chromatic.enabled,
    aa: p.aa === 'none' ? 'none' : 'smaa',
  };
}

/**
 * TSL path: three's node RenderPipeline (epic #434 B2). Null if the module isn't
 * loaded. Exported for the shader warm-up's node warm frame (#576 A.3).
 */
export function createNodeDriver(
  gl: WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  initial: NodePostStructure,
): PostDriver | null {
  const mod = getLoadedNodePost();
  if (!mod) {
    console.warn('[Post] node post module not loaded — rendering the node path without post.');
    return null;
  }
  const pipeline: NodePostPipeline = mod.createNodePostPipeline(gl, scene, camera, initial);
  return {
    apply(p) {
      pipeline.setStructure(nodeStructureFor(p));
      pipeline.update(p);
    },
    setRenderScale(scale) {
      pipeline.setRenderScale(scale);
    },
    render() {
      pipeline.render();
    },
    // PassNode / RTTNode / bloom / GTAO size themselves from the renderer.
    setSize() {},
    dispose() {
      pipeline.dispose();
    },
  };
}
