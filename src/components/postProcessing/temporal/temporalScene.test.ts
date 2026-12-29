import * as THREE from 'three';
import type { PassNode, TextureNode, WebGPURenderer } from 'three/webgpu';
import { uniform } from 'three/tsl';
import { setMotionReactive, motionReactiveNodeOf } from '../../../materials/tsl/motionReactive';
import { defaultReactive, motionBlendOf } from './sceneMotion';
import { temporalAaAllowed } from './temporalGate';
import { createTemporalScene } from './temporalScene';

const comfort = vi.hoisted(() => ({ reducedMotion: false }));
vi.mock('../../../systems/settings/comfortRuntime', () => ({ getComfort: () => comfort }));

function rig(camera: THREE.PerspectiveCamera) {
  const scenePass = {
    getTextureNode: () => ({}) as TextureNode,
    setMRT: vi.fn(),
    contextNode: null,
  };
  const renderer: { coordinateSystem: THREE.CoordinateSystem; reversedDepthBuffer: boolean } = {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    reversedDepthBuffer: false,
  };
  const temporal = createTemporalScene({
    renderer: renderer as unknown as WebGPURenderer,
    camera,
    scenePass: scenePass as unknown as PassNode,
    viewport: new THREE.Vector2(640, 360),
    near: uniform(0.1),
    far: uniform(500),
  });
  return { temporal, renderer, scenePass, resolve: temporal.createResolve({} as TextureNode) };
}

describe('createTemporalScene', () => {
  it('jitters the camera for the draw alone and hands back the same bits, whatever wrote them', () => {
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 500);
    camera.projectionMatrix.elements[8] = 0.0123; // An off-axis projection `updateProjectionMatrix` would lose.
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    const before = camera.projectionMatrix.toArray();
    const inverse = camera.projectionMatrixInverse.toArray();
    const { temporal, resolve, scenePass } = rig(camera);
    expect(scenePass.setMRT).toHaveBeenCalledTimes(1);
    expect(scenePass.contextNode).not.toBeNull();

    const seen = new Set<number>();
    for (let i = 0; i < 4; i += 1) {
      temporal.render(resolve, () => {
        seen.add(camera.projectionMatrix.elements[8]);
        const product = camera.projectionMatrix.clone().multiply(camera.projectionMatrixInverse);
        expect(product.elements[8]).toBeCloseTo(0, 10);
        resolve.drawn = true;
      });
    }
    expect(seen.size).toBe(4);
    expect(() => temporal.render(resolve, () => { throw new Error('lost'); })).toThrow('lost');
    expect(camera.projectionMatrix.toArray()).toEqual(before);
    expect(camera.projectionMatrixInverse.toArray()).toEqual(inverse);
  });

  it('does not advance the sequence for a render three skipped', () => {
    const camera = new THREE.PerspectiveCamera();
    const { temporal, resolve } = rig(camera);
    const jitter = (drawn: boolean) => {
      temporal.render(resolve, () => { resolve.drawn = drawn; });
      return resolve.jitter.toArray();
    };
    const first = jitter(true);
    const second = jitter(false);
    expect(second).not.toEqual(first);
    expect(jitter(true)).toEqual(second);
  });

  it('leaves the projection to three on the frame it converts the camera', () => {
    const camera = new THREE.PerspectiveCamera();
    const { temporal, renderer, resolve } = rig(camera);
    renderer.coordinateSystem = THREE.WebGPUCoordinateSystem;
    temporal.render(resolve, () => {
      camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
      camera.updateProjectionMatrix();
    });
    const converted = new THREE.PerspectiveCamera();
    converted.coordinateSystem = THREE.WebGPUCoordinateSystem;
    converted.updateProjectionMatrix();
    expect(resolve.jitter.length()).toBe(0);
    expect(camera.projectionMatrix.toArray()).toEqual(converted.projectionMatrix.toArray());
  });

  it('draws a tier without a resolve unjittered', () => {
    const camera = new THREE.PerspectiveCamera();
    const { temporal } = rig(camera);
    const before = camera.projectionMatrix.toArray();
    temporal.render(null, () => expect(camera.projectionMatrix.toArray()).toEqual(before));
  });
});

describe('what a material writes', () => {
  it('follows its blending', () => {
    const blend = (parameters: THREE.MeshBasicMaterialParameters) => motionBlendOf(new THREE.MeshBasicMaterial(parameters));
    expect(blend({})).toBe('solid');
    expect(blend({ transparent: true })).toBe('mix');
    expect(blend({ transparent: true, blending: THREE.AdditiveBlending })).toBe('add');
    expect(blend({ transparent: true, blending: THREE.MultiplyBlending })).toBe('keep');
  });

  it('counts sprites and authored sheets as animated, solid scenery and plain glass as not', () => {
    expect(defaultReactive({ transparent: true, isPointsNodeMaterial: true })).toBeGreaterThan(0);
    expect(defaultReactive({ transparent: true, colorNode: {} })).toBeGreaterThan(0);
    expect(defaultReactive({ transparent: false, positionNode: {} })).toBe(0);
    expect(defaultReactive({ transparent: true })).toBe(0);
  });

  it('takes the amount a material was given', () => {
    const material = new THREE.MeshBasicMaterial();
    expect(motionReactiveNodeOf(material)).toBeNull();
    setMotionReactive(material, 0.5);
    expect(motionReactiveNodeOf(material)).not.toBeNull();
  });
});

describe('temporalAaAllowed', () => {
  afterEach(() => {
    comfort.reducedMotion = false;
  });

  it('is off for captures and reduced motion, and ?taa= decides either way', () => {
    expect(temporalAaAllowed('')).toBe(true);
    expect(temporalAaAllowed('?screenshot=1')).toBe(false);
    expect(temporalAaAllowed('?screenshot=1&taa=1')).toBe(true);
    expect(temporalAaAllowed('?taa=0')).toBe(false);
    comfort.reducedMotion = true;
    expect(temporalAaAllowed('')).toBe(false);
  });
});
