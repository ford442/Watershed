/**
 * hostParity — one deterministic frame per dual material host, through both
 * backends (#555 Phase A.2).
 *
 * Every entry of `scripts/glsl-hosts-allowlist.json` is a *dual*: a GLSL factory
 * for `THREE.WebGLRenderer` and a TSL twin for the node renderer. Nothing has
 * ever compared the two, so a look change made on one side only drifts silently.
 * Each scene here builds a small fixed lit set with the host's own factory —
 * called once with `'glsl'` and once with `'tsl'`, exactly as the scene calls it —
 * and renders it on the renderer pair of `parityFrame.ts`. The frames go back to
 * `verification/post_parity.mjs`, which pixelmatches them and fails a scene whose
 * mismatched-pixel share exceeds its `maxMismatch`.
 *
 * `maxMismatch` is a ratchet, not a statement that the twins match: each one was
 * set just above what SwiftShader measured when the scene landed (the measured
 * value is in the comment). Lower it when a twin is brought closer; never raise
 * it to get a look change through — fix the other backend instead. Phase D of
 * #555 deletes the GLSL half, and these scenes are what say it is safe to.
 *
 * Coverage is enforced: `scripts/check-glsl-hosts.mjs` fails when a dual host in
 * the allowlist is not named in some scene's `hosts`.
 */
import * as THREE from 'three';
import type { MaterialBackend } from '../rendering/materialBackend';
import { loadNodeMaterials } from '../materials/nodeMaterials';
import {
  FrameReadback,
  PARITY_HEIGHT,
  PARITY_WIDTH,
  createGlslParityRenderer,
  createNodeParityRenderer,
  settle,
} from './parityFrame';
import { HOST_PARITY_SCENES } from './hostParityScenes';
import { PARITY_TIME, type BuiltHostScene, type HostParityScene, type HostParityResult } from './hostParityFixtures';


// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

/** Run fog, scaled to the parity scenes (camera 6–10 m from the subject, the sky at 70 m). */
const PARITY_FOG_NEAR = 4;
const PARITY_FOG_FAR = 40;

function litScene(spec: HostParityScene, built: BuiltHostScene): THREE.Scene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(spec.background ?? 0x6f93b8);
  // The run always has fog (TrackManager: `Fog(color, 20, 150)`), scaled here to
  // the scenes' metres. Without it a twin that fogs where its GLSL host does not
  // (node materials default to `fog: true`, a ShaderMaterial to false) measured
  // clean while the node path faded stars and far rain into the fog (#594 B.2).
  scene.fog = new THREE.Fog(scene.background, PARITY_FOG_NEAR, PARITY_FOG_FAR);
  scene.add(new THREE.HemisphereLight(0xd8e8ff, 0x3a3020, 0.9));
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
  sun.position.set(4, 8, 5);
  scene.add(sun);
  for (const object of built.objects) scene.add(object);
  return scene;
}

function cameraFor(spec: HostParityScene): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(spec.camera.fov ?? 55, PARITY_WIDTH / PARITY_HEIGHT, 0.1, 400);
  camera.position.set(...spec.camera.position);
  camera.lookAt(...spec.camera.target);
  camera.updateMatrixWorld();
  return camera;
}

const NO_HOOK = THREE.Material.prototype.onBeforeCompile;

function glslMaterialsIn(scene: THREE.Scene): string[] {
  const found: string[] = [];
  scene.traverse((object) => {
    const material = (object as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    for (const m of Array.isArray(material) ? material : material ? [material] : []) {
      if ((m as THREE.ShaderMaterial).isShaderMaterial || m.onBeforeCompile !== NO_HOOK) found.push(`${object.type}:${m.type}`);
    }
  });
  return found;
}

function disposeScene(scene: THREE.Scene): void {
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    for (const m of Array.isArray(material) ? material : material ? [material] : []) {
      for (const value of Object.values(m)) {
        if ((value as THREE.Texture | null)?.isTexture) (value as THREE.Texture).dispose();
      }
      m.dispose();
    }
  });
}

export async function runHostParity(only?: readonly string[]): Promise<HostParityResult[]> {
  await loadNodeMaterials();
  const glsl = createGlslParityRenderer();
  const node = await createNodeParityRenderer();
  const readback = new FrameReadback();
  const results: HostParityResult[] = [];

  const draw = async (
    renderer: { render(scene: THREE.Scene, camera: THREE.Camera): void; domElement: HTMLCanvasElement },
    spec: HostParityScene,
    backend: MaterialBackend,
  ) => {
    const built = spec.build(backend);
    const scene = litScene(spec, built);
    const camera = cameraFor(spec);
    // onBeforeCompile hosts only grow their uniforms at the first compile: draw,
    // then drive time, then draw the frame that is measured.
    renderer.render(scene, camera);
    built.update?.(PARITY_TIME);
    await settle();
    built.update?.(PARITY_TIME);
    renderer.render(scene, camera);
    readback.capture(renderer.domElement);
    const out = { stats: readback.stats(), png: readback.png(), glslMaterials: glslMaterialsIn(scene) };
    disposeScene(scene);
    return out;
  };

  for (const spec of HOST_PARITY_SCENES) {
    if (only && !only.includes(spec.name)) continue;
    const a = await draw(glsl, spec, 'glsl');
    const b = await draw(node, spec, 'tsl');
    results.push({
      scene: spec.name,
      hosts: spec.hosts,
      maxMismatch: spec.maxMismatch,
      tslFallbacks: b.glslMaterials,
      glslLuma: a.stats.luma,
      nodeLuma: b.stats.luma,
      glslPng: a.png,
      nodePng: b.png,
    });
  }

  glsl.dispose();
  node.dispose();
  return results;
}
