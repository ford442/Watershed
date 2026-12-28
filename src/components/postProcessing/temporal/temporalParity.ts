/**
 * temporalParity — temporal AA on a real GPU, against analytic and supersampled
 * references (#669 A), on native WebGPU and the WebGL2 backend.
 *
 *   motion    the vector every kind of surface writes, against the same ray cast
 *             on the CPU; how blended layers mix into it
 *   image     a still and a moving frame against a 16× supersampled one, with the
 *             render-scale valve open and at its floor, next to what the frame
 *             looks like without history
 *   ghosts    what is left behind a moving object, and in a sheet whose pattern
 *             scrolls under a still surface
 *
 * Runs in a browser: `pnpm test:temporal-aa` (verification/temporal_aa.mjs).
 * Never imported by the game.
 */
import * as THREE from 'three';
import { MeshBasicNodeMaterial, RenderPipeline, type WebGPURenderer } from 'three/webgpu';
import { pass, positionLocal, uniform, vec3 } from 'three/tsl';
import { setMotionReactive } from '../../../materials/tsl/motionReactive';
import { isNativeWebGpuBackend } from '../../../rendering/threeInternals';
import { loadNodePost } from '../nodePostLoader';
import { HEIGHT, WIDTH, camera, frames, half, makeRenderer, type TemporalCheck } from './temporalParityRig';
import { ghostChecks, imageChecks } from './temporalParityImages';
import { createTemporalScene } from './temporalScene';
import type { TemporalResolveNode } from './temporalResolve';

// ── Motion ────────────────────────────────────────────────────────────────

interface MotionRig {
  resolve: TemporalResolveNode;
  draw(): void;
  /** Row 0 at the top. */
  read(): Promise<(x: number, y: number) => { x: number; y: number; reactive: number }>;
  dispose(): void;
}

function motionRig(renderer: WebGPURenderer, scene: THREE.Scene, cam: THREE.PerspectiveCamera): MotionRig {
  const scenePass = pass(scene, cam, { samples: 0 });
  const temporal = createTemporalScene({
    renderer,
    camera: cam,
    scenePass,
    viewport: new THREE.Vector2(WIDTH, HEIGHT),
    near: uniform(cam.near),
    far: uniform(cam.far),
  });
  const resolve = temporal.createResolve(scenePass.getTextureNode('output'));
  const pipeline = new RenderPipeline(renderer, resolve.getTextureNode());
  const offscreen = new THREE.RenderTarget(WIDTH, HEIGHT, { depthBuffer: false });
  return {
    resolve,
    draw() {
      // Never the canvas: presenting a WebGPU one brings SwiftShader's GPU process down.
      renderer.setRenderTarget(offscreen);
      temporal.render(resolve, () => pipeline.render());
      renderer.setRenderTarget(null);
    },
    async read() {
      const target = scenePass.renderTarget;
      const index = target.textures.findIndex((t) => t.name === 'motion');
      const raw = await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT, index);
      const data = raw as unknown as Uint16Array;
      // WebGPU pads rows to 256 bytes and starts at the top; WebGL2 packs them and starts at the bottom.
      const webgpu = isNativeWebGpuBackend(renderer);
      const stride = data.length === WIDTH * HEIGHT * 4 ? WIDTH * 4 : Math.ceil((WIDTH * 8) / 256) * 128;
      return (x, y) => {
        const o = (webgpu ? y : HEIGHT - 1 - y) * stride + x * 4;
        return { x: half(data[o] ?? 0), y: half(data[o + 1] ?? 0), reactive: half(data[o + 2] ?? 0) };
      };
    },
    dispose() {
      resolve.dispose();
      pipeline.dispose();
      scenePass.dispose();
      offscreen.dispose();
    },
  };
}

/** NDC motion of the point of the plane z = `planeZ` (moved by `objectStep` this frame) under pixel (x, y). */
function analyticMotion(
  x: number,
  y: number,
  jitter: THREE.Vector2,
  now: THREE.PerspectiveCamera,
  before: THREE.PerspectiveCamera,
  planeZ: number,
  objectStep: THREE.Vector3,
): THREE.Vector2 {
  const ndcX = ((x + 0.5 - jitter.x) / WIDTH) * 2 - 1;
  const ndcY = 1 - ((y + 0.5 - jitter.y) / HEIGHT) * 2;
  const e = now.projectionMatrix.elements;
  const ray = new THREE.Vector3(ndcX / e[0], ndcY / e[5], -1).transformDirection(now.matrixWorld);
  const point = ray.multiplyScalar((planeZ - now.position.z) / ray.z).add(now.position);
  const previous = point.clone().sub(objectStep).applyMatrix4(before.matrixWorldInverse);
  const px = (previous.x * e[0]) / -previous.z;
  const py = (previous.y * e[5]) / -previous.z;
  return new THREE.Vector2(ndcX - px, ndcY - py);
}

interface MotionCase {
  name: string;
  planeZ: number;
  objectStep?: THREE.Vector3;
  reactive: number;
  build(scene: THREE.Scene): THREE.Object3D;
}

const PLANE = () => new THREE.PlaneGeometry(200, 200);

const MOTION_CASES: MotionCase[] = [
  {
    name: 'still mesh, moving camera',
    planeZ: -12,
    reactive: 0,
    build(scene) {
      const mesh = new THREE.Mesh(PLANE(), new THREE.MeshBasicMaterial({ color: 0x808080 }));
      mesh.position.z = -12;
      scene.add(mesh);
      return mesh;
    },
  },
  {
    name: 'moving mesh, moving camera',
    planeZ: -12,
    objectStep: new THREE.Vector3(0.4, -0.2, 0),
    reactive: 0,
    build(scene) {
      const mesh = new THREE.Mesh(PLANE(), new THREE.MeshBasicMaterial({ color: 0x808080 }));
      mesh.position.z = -12;
      scene.add(mesh);
      return mesh;
    },
  },
  {
    // What three's VelocityNode gets wrong: the displacement is not in `positionPrevious`.
    name: 'positionNode displacement (water, VFX sheets)',
    planeZ: -8,
    reactive: 0.35,
    build(scene) {
      const material = new MeshBasicNodeMaterial({ color: 0x808080, transparent: true });
      material.positionNode = positionLocal.add(vec3(0, 0, 4));
      setMotionReactive(material, 0.35);
      const mesh = new THREE.Mesh(PLANE(), material);
      mesh.position.z = -12;
      scene.add(mesh);
      return mesh;
    },
  },
  {
    name: 'instanced mesh, slots re-uploaded but still',
    planeZ: -9,
    reactive: 0,
    build(scene) {
      const mesh = new THREE.InstancedMesh(PLANE(), new THREE.MeshBasicMaterial({ color: 0x808080 }), 2);
      mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, 3));
      mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, -30));
      mesh.position.z = -12;
      mesh.frustumCulled = false;
      mesh.userData['instancesMoved'] = 0;
      mesh.onBeforeRender = () => {
        mesh.instanceMatrix.needsUpdate = true;
      };
      scene.add(mesh);
      return mesh;
    },
  },
];

async function motionChecks(backend: string, renderer: WebGPURenderer): Promise<TemporalCheck[]> {
  const checks: TemporalCheck[] = [];
  for (const test of MOTION_CASES) {
    const scene = new THREE.Scene();
    const object = test.build(scene);
    const step3 = test.objectStep ?? new THREE.Vector3();
    const cam = camera();
    const rig = motionRig(renderer, scene, cam);
    let before = cam.clone();
    await frames(5, () => {
      before = cam.clone();
      cam.position.add(new THREE.Vector3(0.25, 0.1, -0.35));
      cam.rotateY(0.02);
      cam.updateMatrixWorld();
      object.position.add(step3);
      rig.draw();
    });
    const at = await rig.read();
    let worst = 0;
    let reactive = 0;
    let longest = 0;
    for (let y = 4; y < HEIGHT; y += 11) {
      for (let x = 4; x < WIDTH; x += 13) {
        const got = at(x, y);
        const want = analyticMotion(x, y, rig.resolve.jitter, cam, before, test.planeZ, step3);
        worst = Math.max(worst, Math.hypot(((got.x - want.x) * WIDTH) / 2, ((got.y - want.y) * HEIGHT) / 2));
        longest = Math.max(longest, Math.hypot((want.x * WIDTH) / 2, (want.y * HEIGHT) / 2));
        reactive = Math.max(reactive, Math.abs(got.reactive - test.reactive));
      }
    }
    checks.push({
      backend,
      name: `motion: ${test.name}`,
      ok: worst < 0.05 && reactive < 0.01 && longest > 1,
      detail: `max error ${worst.toFixed(4)} px of ${longest.toFixed(1)} px, reactive off by ${reactive.toFixed(3)}`,
    });
    rig.dispose();
  }

  // Blended layers over a still wall, still camera: the wall's motion is 0, so the target shows what each layer added.
  const layers: Array<[string, Partial<THREE.MeshBasicMaterialParameters>, number]> = [
    ['25 % alpha sheet', { blending: THREE.NormalBlending, opacity: 0.25 }, 0.2],
    ['25 % additive glow', { blending: THREE.AdditiveBlending, opacity: 0.25 }, 0.2],
    ['multiply layer', { blending: THREE.MultiplyBlending, premultipliedAlpha: true }, 0],
  ];
  for (const [name, parameters, want] of layers) {
    const scene = new THREE.Scene();
    const wall = new THREE.Mesh(PLANE(), new THREE.MeshBasicMaterial({ color: 0x404040 }));
    wall.position.z = -12;
    const material = new MeshBasicNodeMaterial({ color: 0xffffff, transparent: true, depthWrite: false, ...parameters });
    setMotionReactive(material, 0.8);
    const sheet = new THREE.Mesh(PLANE(), material);
    sheet.position.z = -6;
    scene.add(wall, sheet);
    const rig = motionRig(renderer, scene, camera());
    await frames(3, () => rig.draw());
    const got = (await rig.read())(80, 48);
    const off = Math.max(Math.abs(got.reactive - want), Math.abs(got.x), Math.abs(got.y));
    checks.push({
      backend,
      name: `motion: ${name} mixes in by coverage`,
      ok: off < 0.01,
      detail: `reactive ${got.reactive.toFixed(3)} (want ${want}), motion ${got.x.toFixed(4)}, ${got.y.toFixed(4)}`,
    });
    rig.dispose();
  }
  return checks;
}

const GROUPS = { motion: motionChecks, image: imageChecks, ghosts: ghostChecks };
type TemporalGroup = keyof typeof GROUPS;

/** One backend, one group: the harness runs them on a page each, side by side. */
export async function runTemporalGroup(backend: string, group: TemporalGroup): Promise<TemporalCheck[]> {
  await loadNodePost();
  const renderer = await makeRenderer(backend);
  const checks = await GROUPS[group](backend, renderer);
  renderer.dispose();
  return checks;
}
