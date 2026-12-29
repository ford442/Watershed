/**
 * temporalScene — what a scene pass needs to feed temporal AA (#669 A): its second
 * output (sceneMotion.ts), a resolve per post structure, and the jitter around
 * each frame's render.
 */
import * as THREE from 'three';
import type { PassNode, TextureNode, WebGPURenderer } from 'three/webgpu';
import type { FloatUniform } from '../../../materials/tsl/nodeTypes';
import type { ScenePassOutputs } from '../../../rendering/scenePassOutputs';
import { MOTION_OUTPUT, createSceneMotion } from './sceneMotion';
import { jitterOffset, jitterProjection } from './temporalMath';
import { TemporalResolveNode } from './temporalResolve';

export interface TemporalSceneOptions {
  renderer: WebGPURenderer;
  camera: THREE.Camera;
  scenePass: PassNode;
  /** Pixels of the scene target the valve has open; live. */
  viewport: THREE.Vector2;
  near: FloatUniform;
  far: FloatUniform;
}

export interface TemporalScene {
  /** The scene pass's outputs, for another pass that draws the same scene. */
  readonly outputs: ScenePassOutputs;
  /** A resolve of `color`, which must be texel for texel the scene pass's target. */
  createResolve(color: TextureNode): TemporalResolveNode;
  /** `draw` one frame through `resolve`, or through a tier without one (null: no jitter). */
  render(resolve: TemporalResolveNode | null, draw: () => void): void;
}

/** True when three will rewrite the projection on this camera's next render (its depth row, or its coordinate system). */
function awaitsFirstRender(camera: THREE.Camera, renderer: WebGPURenderer): boolean {
  const { reversedDepthBuffer, coordinateSystem } = renderer as unknown as {
    reversedDepthBuffer: boolean;
    coordinateSystem: number;
  };
  return camera.coordinateSystem !== coordinateSystem || (reversedDepthBuffer && !camera.reversedDepth);
}

export function createTemporalScene(options: TemporalSceneOptions): TemporalScene {
  const { renderer, camera, scenePass, viewport, near, far } = options;
  const motion = createSceneMotion(camera);
  scenePass.setMRT(motion.mrt);
  scenePass.contextNode = motion.refreshContext;

  const projection = new THREE.Matrix4();
  const projectionInverse = new THREE.Matrix4();
  let jitterIndex = 0;

  return {
    outputs: { mrt: motion.mrt, names: ['output', MOTION_OUTPUT] },
    createResolve(color) {
      return new TemporalResolveNode({
        color,
        depth: scenePass.getTextureNode('depth'),
        motion: scenePass.getTextureNode(MOTION_OUTPUT),
        scenePass,
        viewport,
        near,
        far,
        projection: motion.projection,
        cameraDelta: motion.objects.cameraDelta,
      });
    },
    render(resolve, draw) {
      const cut = motion.begin();
      if (!resolve) {
        // The motion output is still drawn; keeping its "previous frame" current costs nothing.
        draw();
        motion.end(true);
        return;
      }
      if (cut) resolve.resetHistory();
      resolve.drawn = false;
      const jittered = !awaitsFirstRender(camera, renderer);
      if (jittered) {
        projection.copy(camera.projectionMatrix);
        projectionInverse.copy(camera.projectionMatrixInverse);
        jitterOffset(jitterIndex, resolve.jitter);
        jitterProjection(camera.projectionMatrix, resolve.jitter.x, resolve.jitter.y, viewport.x, viewport.y);
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      } else {
        resolve.jitter.set(0, 0);
      }
      try {
        draw();
      } finally {
        if (jittered) {
          camera.projectionMatrix.copy(projection);
          camera.projectionMatrixInverse.copy(projectionInverse);
        }
      }
      // Twice inside one frame id, three draws the scene once: the second call is not a frame.
      motion.end(resolve.drawn);
      if (resolve.drawn) jitterIndex += 1;
    },
  };
}
