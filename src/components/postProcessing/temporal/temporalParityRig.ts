/**
 * temporalParityRig — a small renderer per backend, a frame loop, and linear
 * read-back for the temporal AA suite (temporalParity.ts). Harness only.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createNodePostPipeline, type NodePostPipeline } from '../nodePostPipeline';
import { isNativeWebGpuBackend } from '../../../rendering/threeInternals';
import type { PostAaTier } from '../postFrameParams';

export interface TemporalCheck {
  backend: string;
  name: string;
  ok: boolean;
  detail: string;
}

export const WIDTH = 160;
export const HEIGHT = 96;
export const SUPERSAMPLE = 4;

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** One frame of the page's loop: three bumps its node frame id on its own rAF, which runs before ours. */
export async function frames(count: number, draw: (i: number) => void): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await nextFrame();
    draw(i);
  }
}

export async function makeRenderer(backend: string, width = WIDTH, height = HEIGHT): Promise<WebGPURenderer> {
  // As the game builds it: reversed-Z on native WebGPU, forward on the WebGL2 backend.
  const renderer = new WebGPURenderer({
    antialias: false,
    forceWebGL: backend === 'webgl2',
    reversedDepthBuffer: backend === 'webgpu',
  });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  await renderer.init();
  // Three's own loop has to run for the node frame id to move.
  void renderer.setAnimationLoop(() => {});
  return renderer;
}

export const camera = (): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(60, WIDTH / HEIGHT, 0.1, 500);
  c.position.set(0, 0, 0);
  c.updateMatrixWorld();
  return c;
};

export const half = (value: number): number => THREE.DataUtils.fromHalfFloat(value);

/** Linear RGB, row 0 at the top. */
export interface Image {
  width: number;
  height: number;
  data: Float32Array;
}

async function readImage(renderer: WebGPURenderer, target: THREE.RenderTarget): Promise<Image> {
  const { width, height } = target;
  const raw = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as unknown as Uint16Array;
  const webgpu = isNativeWebGpuBackend(renderer);
  const stride = raw.length === width * height * 4 ? width * 4 : Math.ceil((width * 8) / 256) * 128;
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (webgpu ? y : height - 1 - y) * stride + x * 4;
      for (let c = 0; c < 3; c += 1) data[(y * width + x) * 3 + c] = half(raw[o + c] ?? 0);
    }
  }
  return { width, height, data };
}

export function boxDown(image: Image, factor: number): Image {
  const width = image.width / factor;
  const height = image.height / factor;
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const o = (Math.floor(y / factor) * width + Math.floor(x / factor)) * 3;
      for (let c = 0; c < 3; c += 1) data[o + c] = (data[o + c] ?? 0) + (image.data[(y * image.width + x) * 3 + c] ?? 0) / factor ** 2;
    }
  }
  return { width, height, data };
}

export function rmse(a: Image, b: Image, border = 3): number {
  let sum = 0;
  let count = 0;
  for (let y = border; y < a.height - border; y += 1) {
    for (let x = border * 3; x < (a.width - border) * 3; x += 1) {
      const d = (a.data[y * a.width * 3 + x] ?? 0) - (b.data[y * a.width * 3 + x] ?? 0);
      sum += d * d;
      count += 1;
    }
  }
  return Math.sqrt(sum / count);
}

export const STRUCTURE = { bloom: false, ssao: false, godRays: false, chromatic: false };

interface ImageRig {
  post: NodePostPipeline;
  draw(): void;
  image(): Promise<Image>;
  dispose(): void;
}

export function imageRig(renderer: WebGPURenderer, scene: THREE.Scene, cam: THREE.Camera, aa: PostAaTier, scale: number, ssao = false): ImageRig {
  const post = createNodePostPipeline(renderer, scene, cam, { ...STRUCTURE, ssao, aa });
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.RenderTarget(size.x, size.y, { type: THREE.HalfFloatType, depthBuffer: false });
  post.setRenderScale(scale);
  return {
    post,
    draw() {
      renderer.setRenderTarget(target);
      post.render();
      renderer.setRenderTarget(null);
    },
    image: () => readImage(renderer, target),
    dispose() {
      post.dispose();
      target.dispose();
    },
  };
}
