/**
 * temporalParityImages — resolved frames against supersampled ones, and what is
 * left behind things that move (temporalParity.ts). Harness only.
 */
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type Node, type WebGPURenderer } from 'three/webgpu';
import { Fn, float, fract, step, uniform, uv, vec3 } from 'three/tsl';
import { WATER_SHADER } from '../../../constants/game';
import { setMotionReactive } from '../../../materials/tsl/motionReactive';
import type { PostAaTier } from '../postFrameParams';
import {
  HEIGHT,
  STRUCTURE,
  SUPERSAMPLE,
  WIDTH,
  boxDown,
  camera,
  frames,
  imageRig,
  makeRenderer,
  rmse,
  type Image,
  type TemporalCheck,
} from './temporalParityRig';

/** Slats, a tilted fence and a checkered floor: edges at every angle, and detail near the pixel size. */
function detailScene(): THREE.Scene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0.35, 0.45, 0.6);
  const checker = new MeshBasicNodeMaterial();
  checker.colorNode = Fn(() => {
    const stripe = (at: Node<'float'>) => step(0.5, fract(at.mul(30)));
    return vec3(stripe(uv().x).sub(stripe(uv().y)).abs().mul(0.5).add(0.15));
  })();
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), checker);
  floor.rotation.x = -Math.PI / 2;
  // Its near edge stays ahead of the camera: SwiftShader cannot interpolate from a vertex at w = 0.
  floor.position.set(0, -2, -34);
  scene.add(floor);
  const bright = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.75, 0.7, 0.6) });
  const dark = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.05, 0.06, 0.05) });
  for (let i = 0; i < 14; i += 1) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(0.12, 6, 0.12), i % 2 ? bright : dark);
    slat.position.set(-5 + i * 0.75, 0.5, -9 - (i % 3) * 2);
    slat.rotation.z = 0.12 + i * 0.04;
    scene.add(slat);
  }
  return scene;
}

/** What the camera sees with 16 samples a pixel. */
async function reference(backend: string, scene: THREE.Scene, cam: THREE.PerspectiveCamera): Promise<Image> {
  const renderer = await makeRenderer(backend, WIDTH * SUPERSAMPLE, HEIGHT * SUPERSAMPLE);
  const rig = imageRig(renderer, scene, cam.clone(), 'none', 1);
  await frames(2, () => rig.draw());
  const image = boxDown(await rig.image(), SUPERSAMPLE);
  rig.dispose();
  renderer.dispose();
  return image;
}

export async function imageChecks(backend: string, renderer: WebGPURenderer): Promise<TemporalCheck[]> {
  const checks: TemporalCheck[] = [];
  const path = (i: number, count: number, cam: THREE.PerspectiveCamera, moving: boolean) => {
    const t = moving ? i - (count - 1) : 0;
    cam.position.set(t * 0.06, t * 0.01, -t * 0.12);
    cam.rotation.set(0, t * 0.004, 0);
    cam.updateMatrixWorld();
  };
  for (const moving of [false, true]) {
    const end = camera();
    path(0, 1, end, false);
    const truth = await reference(backend, detailScene(), end);
    for (const scale of [1, 0.7, 0.5]) {
      const errors: Record<string, number> = {};
      for (const aa of ['none', 'traa'] as const) {
        const cam = camera();
        const rig = imageRig(renderer, detailScene(), cam, aa, scale);
        const count = aa === 'traa' ? 48 : 2;
        await frames(count, (i) => {
          path(i, count, cam, moving);
          rig.draw();
        });
        errors[aa] = rmse(await rig.image(), truth);
        rig.dispose();
      }
      const none = errors['none'] ?? 0;
      const traa = errors['traa'] ?? 1;
      checks.push({
        backend,
        name: `image: ${moving ? 'moving' : 'still'} camera, render scale ${scale}`,
        ok: traa < none * (moving ? 0.85 : 0.65),
        detail: `RMSE to 16× supersampled: ${traa.toFixed(4)} with history, ${none.toFixed(4)} without`,
      });
    }
  }

  // The valve moving must not drop or shift the picture.
  {
    const cam = camera();
    const rig = imageRig(renderer, detailScene(), cam, 'traa', 1);
    await frames(24, () => rig.draw());
    const open = await rig.image();
    let worst = 0;
    for (const scale of [0.8, 0.5, 1]) {
      rig.post.setRenderScale(scale);
      await frames(1, () => rig.draw());
      worst = Math.max(worst, rmse(await rig.image(), open));
    }
    checks.push({
      backend,
      name: 'image: a valve step keeps the history',
      ok: worst < 0.05,
      detail: `RMSE one frame after a step ≤ ${worst.toFixed(4)}`,
    });
    rig.dispose();
  }

  // The same tier with AO in the graph (its own full-target input), and back.
  {
    const cam = camera();
    const rig = imageRig(renderer, detailScene(), cam, 'traa', 1);
    await frames(16, () => rig.draw());
    const plain = await rig.image();
    rig.post.setStructure({ ...STRUCTURE, ssao: true, aa: 'traa' });
    await frames(16, () => rig.draw());
    const occluded = await rig.image();
    rig.post.setStructure({ ...STRUCTURE, aa: 'smaa' });
    await frames(2, () => rig.draw());
    const spatial = await rig.image();
    const mean = (image: Image) => image.data.reduce((sum, v) => sum + v, 0) / image.data.length;
    const ratio = mean(occluded) / mean(plain);
    checks.push({
      backend,
      name: 'image: AO and SMAA structures on the motion pipeline',
      ok: ratio > 0.6 && ratio <= 1.001 && rmse(spatial, plain) < 0.12,
      detail: `AO keeps ${(ratio * 100).toFixed(1)} % of the light; SMAA differs from the resolve by ${rmse(spatial, plain).toFixed(4)}`,
    });
    rig.dispose();
  }
  return checks;
}

// ── Ghosts ────────────────────────────────────────────────────────────────

export async function ghostChecks(backend: string, renderer: WebGPURenderer): Promise<TemporalCheck[]> {
  const checks: TemporalCheck[] = [];
  // A bright box crosses a detailed background: where it was, the background must be back.
  for (const scale of [1, 0.5]) {
    const cam = camera();
    const scene = detailScene();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 0.4), new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 1, 0.2) }));
    scene.add(box);
    const still = imageRig(renderer, scene, cam, 'traa', scale);
    box.visible = false;
    await frames(32, () => still.draw());
    const empty = await still.image();
    still.dispose();

    box.visible = true;
    const rig = imageRig(renderer, scene, cam, 'traa', scale);
    const place = (i: number) => box.position.set(-2.4 + i * 0.12, 0, -5);
    await frames(30, (i) => {
      place(i);
      rig.draw();
    });
    const image = await rig.image();
    rig.dispose();
    // Pixels the box left three to ten frames ago, inside its rows. Signed: a pixel just uncovered is
    // still aliased, which averages out over them; what the box leaves behind only ever adds red.
    const pxPerMetre = HEIGHT / 2 / Math.tan(Math.PI / 6) / (5 - 0.2);
    const trailing = WIDTH / 2 + (box.position.x - 0.6) * pxPerMetre;
    const perFrame = 0.12 * pxPerMetre;
    let sum = 0;
    let count = 0;
    for (let y = HEIGHT / 2 - 8; y < HEIGHT / 2 + 8; y += 1) {
      for (let x = Math.ceil(trailing - perFrame * 10); x < trailing - perFrame * 3; x += 1) {
        const o = (y * WIDTH + x) * 3;
        const redder = (from: Image) => (from.data[o] ?? 0) - (from.data[o + 2] ?? 0);
        sum += redder(image) - redder(empty);
        count += 1;
      }
    }
    checks.push({
      backend,
      name: `ghosts: behind a moving box, render scale ${scale}`,
      ok: count > 0 && Math.abs(sum / count) < 0.04,
      detail: `mean excess red ${(sum / count).toFixed(4)} over ${count} px (the box is 4.0 in red)`,
    });
  }

  // A pattern scrolling on a still sheet, as foam does: the reactive amount is what keeps it from smearing.
  const lag = async (reactive: number, aa: PostAaTier = 'traa'): Promise<number> => {
    const time = uniform(0);
    const sheet = (): THREE.Scene => {
      const scene = new THREE.Scene();
      const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
      material.colorNode = vec3(step(0.5, fract(uv().x.mul(12).add(time))).mul(0.6).add(0.1));
      setMotionReactive(material, float(reactive));
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), material);
      mesh.position.z = -8;
      scene.add(mesh);
      return scene;
    };
    const cam = camera();
    const rig = imageRig(renderer, sheet(), cam, aa, 1);
    await frames(30, (i) => {
      time.value = i * 0.04;
      rig.draw();
    });
    const image = await rig.image();
    rig.dispose();
    return rmse(image, await reference(backend, sheet(), cam));
  };
  const smeared = await lag(0);
  const held = await lag(WATER_SHADER.MOTION_REACTIVE);
  const aliased = await lag(0, 'none');
  checks.push({
    backend,
    name: 'ghosts: a scrolling pattern (water foam)',
    ok: held < aliased * 1.25 && held < smeared * 0.75,
    detail: `RMSE ${held.toFixed(4)} at the water's reactive amount, ${smeared.toFixed(4)} without one, ${aliased.toFixed(4)} for a single frame`,
  });

  // A cut: the first frame after it is the new view, not a blend.
  {
    const cam = camera();
    const rig = imageRig(renderer, detailScene(), cam, 'traa', 1);
    await frames(16, () => rig.draw());
    cam.position.set(30, 5, 0);
    cam.rotation.set(0, 2.5, 0);
    cam.updateMatrixWorld();
    await frames(1, () => rig.draw());
    const image = await rig.image();
    rig.dispose();
    const fresh = imageRig(renderer, detailScene(), cam.clone(), 'none', 1);
    await frames(2, () => fresh.draw());
    const off = rmse(image, await fresh.image());
    fresh.dispose();
    checks.push({ backend, name: 'ghosts: a camera cut', ok: off < 0.06, detail: `RMSE to the new view ${off.toFixed(4)}` });
  }
  return checks;
}
