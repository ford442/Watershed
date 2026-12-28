import * as THREE from 'three';
import { effectsForLODQuality } from '../../systems/settings/settingsDerive';
import {
  AA_TIER_HOLD_FRAMES,
  DEFAULT_POST_TUNING,
  aaSceneSamples,
  aaTierFor,
  computePostFrameParams,
  createPostSmoothedState,
  type PostAaTier,
  type PostFrameParams,
  type PostQualityLevel,
} from './postFrameParams';
import { createNodeDriver, initialNodeStructure, nodeStructureFor } from './nodeDriver';
import { getScenePassOutputs } from '../../rendering/scenePassOutputs';
import { loadNodePost, requireNodePost } from './nodePostLoader';
import type { NodePostStructure } from './nodePostPipeline';

const made = vi.hoisted(() => ({ samples: [] as number[] }));

vi.mock('three/tsl', async (importOriginal) => {
  const real = await importOriginal<typeof import('three/tsl')>();
  return {
    ...real,
    pass: (...args: unknown[]) => {
      made.samples.push((args[2] as { samples: number }).samples);
      return (real.pass as (...a: unknown[]) => unknown)(...args);
    },
  };
});
vi.mock('three/examples/jsm/tsl/display/SMAANode.js', () => ({
  smaa: () => ({ nodeType: 'vec4', dispose: () => {} }),
}));
vi.mock('three/examples/jsm/tsl/display/BloomNode.js', () => ({
  bloom: () => ({ rgb: {}, dispose: () => {} }),
}));
vi.mock('three/examples/jsm/tsl/display/DenoiseNode.js', () => ({
  denoise: () => ({ nodeType: 'vec4', r: {}, dispose: () => {} }),
}));
vi.mock('three/examples/jsm/tsl/display/GTAONode.js', () => ({
  ao: () => ({ resolutionScale: 1, getTextureNode: () => ({ r: {} }), dispose: () => {} }),
}));

const QUALITIES: PostQualityLevel[] = ['low', 'medium', 'high', 'ultra'];

function frame(aa: PostAaTier, quality: PostQualityLevel = 'high', temporal = false): PostFrameParams {
  const params = computePostFrameParams(
    {
      delta: 1 / 60, elapsed: 1, velocity: 0, waterfallIntensity: 0, isTightCanyon: false,
      biomeId: 'canyonSummer', weatherType: 'clear', timeOfDay: 0.5,
      sunWorldPosition: new THREE.Vector3(0, 30, -100), camera: new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500),
      quality, enableGodRays: false, volumetricSamples: 16, effectPresence: effectsForLODQuality(quality), temporal,
      isRunner: true, sprintStamina: 1, boostActive: 0, boostIntensity: 0, aspectRatio: 16 / 9,
    },
    DEFAULT_POST_TUNING,
    createPostSmoothedState(),
  );
  return { ...params, aa };
}

function build(initial: NodePostStructure) {
  const domElement = document.createElement('canvas');
  domElement.width = 1280;
  domElement.height = 720;
  const renderer = { isWebGPURenderer: true, domElement };
  return buildOn(renderer, initial);
}

const buildOn = (renderer: object, initial: NodePostStructure) =>
  createNodeDriver(renderer as never, new THREE.Scene(), new THREE.PerspectiveCamera(), initial);

const hold = (driver: ReturnType<typeof build>, aa: PostAaTier) => {
  for (let i = 0; i < AA_TIER_HOLD_FRAMES; i++) driver.apply(frame(aa));
};

beforeEach(() => {
  made.samples.length = 0;
});

describe('the AA mapping', () => {
  it('maps each quality to one tier, and each tier to one scene sample count', () => {
    const tiers = (allowed: boolean) =>
      QUALITIES.map((quality) => aaTierFor(quality, effectsForLODQuality(quality).temporalAA && allowed));
    expect(tiers(true)).toEqual(['none', 'smaa', 'traa', 'traa']);
    // A capture run, or reduced motion: no history (#669 A).
    expect(tiers(false)).toEqual(['none', 'smaa', 'smaa', 'msaa4']);
    expect((['none', 'smaa', 'msaa4', 'traa'] as const).map(aaSceneSamples)).toEqual([0, 0, 4, 0]);
  });

  it('hands the tier to the graph unchanged, from the first structure and from every frame', () => {
    const effectPresence = effectsForLODQuality('ultra');
    expect(initialNodeStructure({ effectPresence, quality: 'ultra', enableGodRays: true, temporal: false }).aa).toBe('msaa4');
    expect(initialNodeStructure({ effectPresence, quality: 'ultra', enableGodRays: true, temporal: true }).aa).toBe('traa');
    expect(initialNodeStructure({ effectPresence: effectsForLODQuality('low'), quality: 'low', enableGodRays: true, temporal: true }).aa).toBe('none');
    for (const aa of ['none', 'smaa', 'msaa4', 'traa'] as const) {
      expect(nodeStructureFor(frame(aa)).aa).toBe(aa);
    }
  });
});

describe('createNodeDriver', () => {
  it('refuses to build before the node post module has loaded', async () => {
    expect(() => requireNodePost()).toThrow(/loadNodePost/);
    await loadNodePost();
    expect(requireNodePost().createNodePostPipeline).toBeTypeOf('function');
  });

  describe('once loaded', () => {
    beforeAll(async () => {
      await loadNodePost();
    });

    it('builds the scene pass for the initial tier', () => {
      for (const quality of QUALITIES) {
        build(initialNodeStructure({ effectPresence: effectsForLODQuality(quality), quality, enableGodRays: true, temporal: false }));
      }
      expect(made.samples).toEqual([0, 0, 0, 4]);
    });

    it('adds a pipeline only when the committed tier first crosses the sample count, and not on a short wobble', () => {
      const driver = build(nodeStructureFor(frame('smaa')));
      expect(made.samples).toEqual([0]);

      for (let i = 0; i < 20; i++) driver.apply(frame(i % 3 === 0 ? 'msaa4' : 'smaa'));
      expect(made.samples).toEqual([0]);

      hold(driver, 'msaa4');
      expect(made.samples).toEqual([0, 4]);

      // none <-> smaa and any change that keeps the sample count rebuild nothing.
      hold(driver, 'msaa4');
      expect(made.samples).toEqual([0, 4]);

      // Back below msaa4, and up again: both pipelines are kept (#668 B).
      hold(driver, 'none');
      expect(made.samples).toEqual([0, 4]);
      hold(driver, 'smaa');
      hold(driver, 'msaa4');
      hold(driver, 'none');
      expect(made.samples).toEqual([0, 4]);
    });

    it('builds the motion pipeline once, and lets the single-sample tiers stay on it', () => {
      const driver = build(nodeStructureFor(frame('smaa')));
      hold(driver, 'traa');
      // A second pipeline: the first one's scene pass writes no motion.
      expect(made.samples).toEqual([0, 0]);
      // The adaptive valve's High → Medium → Low → High compiles no scene program (#668 B).
      for (const aa of ['smaa', 'none', 'traa', 'smaa'] as const) hold(driver, aa);
      expect(made.samples).toEqual([0, 0]);
      hold(driver, 'msaa4');
      hold(driver, 'traa');
      expect(made.samples).toEqual([0, 0, 4]);
      expect(() => {
        driver.render();
        driver.dispose();
      }).not.toThrow();
    });

    it('publishes the outputs of the pipeline that draws, and a throwaway driver takes back only its own', () => {
      const renderer = { isWebGPURenderer: true, domElement: document.createElement('canvas') };
      const warm = buildOn(renderer, nodeStructureFor(frame('traa')));
      const run = buildOn(renderer, nodeStructureFor(frame('traa')));
      const outputs = getScenePassOutputs(renderer as never);
      expect(outputs?.names).toEqual(['output', 'motion']);
      warm.dispose();
      expect(getScenePassOutputs(renderer as never)).toBe(outputs);
      hold(run, 'msaa4');
      expect(getScenePassOutputs(renderer as never)).toBeNull();
      hold(run, 'smaa');
      expect(getScenePassOutputs(renderer as never)).toBe(outputs);
      run.dispose();
      expect(getScenePassOutputs(renderer as never)).toBeNull();
    });

    it('keeps rendering and disposes cleanly across a rebuild', () => {
      const driver = build(nodeStructureFor(frame('smaa')));
      driver.setRenderScale(0.75);
      hold(driver, 'msaa4');
      expect(() => {
        driver.render();
        driver.dispose();
      }).not.toThrow();
      expect(made.samples).toEqual([0, 4]);
    });
  });
});
