import * as THREE from 'three';
import { qualityToEffects } from '../../systems/settings/settingsDerive';
import { createNodePostPipeline, nodePostStructureKey, type NodePostStructure } from './nodePostPipeline';
import { DEFAULT_POST_TUNING, computePostFrameParams, createPostSmoothedState } from './postFrameParams';

const made = vi.hoisted(() => ({ bloom: 0, ao: 0, smaa: 0, disposed: 0, passOptions: [] as Array<{ samples?: number } | undefined> }));

// The stub `pass` is a bare proxy node: record the options the scene pass is built with.
vi.mock('three/tsl', async (importOriginal) => {
  const real = await importOriginal<typeof import('three/tsl')>();
  return {
    ...real,
    pass: (...args: unknown[]) => {
      made.passOptions.push(args[2] as { samples?: number } | undefined);
      return (real.pass as (...a: unknown[]) => unknown)(...args);
    },
  };
});

vi.mock('three/examples/jsm/tsl/display/SMAANode.js', () => ({
  smaa: () => {
    made.smaa += 1;
    return { nodeType: 'vec4', dispose: () => (made.disposed += 1) };
  },
}));

vi.mock('three/examples/jsm/tsl/display/BloomNode.js', () => ({
  bloom: () => {
    made.bloom += 1;
    return { rgb: {}, dispose: () => (made.disposed += 1) };
  },
}));
vi.mock('three/examples/jsm/tsl/display/DenoiseNode.js', () => ({
  denoise: () => ({ nodeType: 'vec4', r: {}, dispose: () => (made.disposed += 1) }),
}));
vi.mock('three/examples/jsm/tsl/display/GTAONode.js', () => ({
  ao: () => {
    made.ao += 1;
    return { resolutionScale: 1, getTextureNode: () => ({ r: {} }), dispose: () => (made.disposed += 1) };
  },
}));

const ALL: NodePostStructure = { bloom: true, ssao: true, godRays: true, chromatic: true, aa: 'none' };

function makePipeline(structure: NodePostStructure = ALL) {
  // The scene viewport reads backing-store dimensions; no GL context needed.
  const domElement = document.createElement('canvas');
  domElement.width = 1280;
  domElement.height = 720;
  const renderer = { isWebGPURenderer: true, domElement };
  return createNodePostPipeline(renderer as never, new THREE.Scene(), new THREE.PerspectiveCamera(), structure);
}

beforeEach(() => {
  made.bloom = 0;
  made.ao = 0;
  made.smaa = 0;
  made.disposed = 0;
  made.passOptions.length = 0;
});

describe('createNodePostPipeline', () => {
  it('builds only the expensive passes the structure asks for', () => {
    makePipeline({ bloom: true, ssao: false, godRays: false, chromatic: false, aa: 'none' });
    expect(made.bloom).toBe(1);
    expect(made.ao).toBe(0);
  });

  it('rebuilds the graph only when the structure changes', () => {
    const post = makePipeline();
    expect(made.bloom).toBe(1);
    expect(post.setStructure(ALL)).toBe(false);
    expect(made.bloom).toBe(1);

    post.pipeline.needsUpdate = false;
    expect(post.setStructure({ ...ALL, ssao: false })).toBe(true);
    // Old bloom + GTAO + its denoise disposed, a fresh bloom built, no new GTAO.
    expect(made.disposed).toBe(3);
    expect(made.bloom).toBe(2);
    expect(made.ao).toBe(1);
    expect(post.pipeline.needsUpdate).toBe(true);
  });

  it('accepts a frame of shared post params and renders through the pipeline', () => {
    const post = makePipeline();
    const camera = new THREE.PerspectiveCamera();
    const params = computePostFrameParams(
      {
        delta: 1 / 60,
        elapsed: 1,
        velocity: 10,
        waterfallIntensity: 0.5,
        isTightCanyon: true,
        biomeId: 'slotCanyon',
        weatherType: 'clear',
        timeOfDay: 0.5,
        sunWorldPosition: new THREE.Vector3(0, 30, -100),
        camera,
        quality: 'high',
        enableGodRays: true,
        volumetricSamples: 48,
        effectPresence: qualityToEffects('high'),
        isRunner: true,
        sprintStamina: 1,
        boostActive: 0,
        boostIntensity: 0,
        aspectRatio: 16 / 9,
      },
      DEFAULT_POST_TUNING,
      createPostSmoothedState(),
    );
    expect(() => post.update(params)).not.toThrow();
    post.render();
    expect((post.pipeline as unknown as { renderCount: number }).renderCount).toBe(1);
    post.dispose();
  });

  it('keys structures stably', () => {
    expect(nodePostStructureKey(ALL)).toBe('1111-');
    expect(nodePostStructureKey({ bloom: false, ssao: true, godRays: false, chromatic: true, aa: 'smaa' })).toBe('0101S');
    expect(nodePostStructureKey({ ...ALL, aa: 'msaa4' })).toBe('1111M');
  });

  it('switches SMAA live by rebuilding the graph, with exactly one output transform', () => {
    const post = makePipeline();
    expect(made.smaa).toBe(0);
    expect(post.pipeline.outputColorTransform).toBe(true);

    expect(post.setStructure({ ...ALL, aa: 'smaa' })).toBe(true);
    expect(made.smaa).toBe(1);
    // The transform moved inside the graph (renderOutput before SMAA).
    expect(post.pipeline.outputColorTransform).toBe(false);
    expect((post.pipeline.outputNode as { type?: string }).type).not.toBe('renderOutput');

    expect(post.setStructure(ALL)).toBe(true);
    expect(post.pipeline.outputColorTransform).toBe(true);
  });

  it('multisamples the scene pass for msaa4 only, with no SMAA and one output transform', () => {
    const msaa = makePipeline({ ...ALL, aa: 'msaa4' });
    expect(made.passOptions).toEqual([{ samples: 4 }]);
    expect(msaa.samples).toBe(4);
    expect(made.smaa).toBe(0);
    expect(msaa.pipeline.outputColorTransform).toBe(true);

    for (const aa of ['none', 'smaa'] as const) {
      made.passOptions.length = 0;
      const post = makePipeline({ ...ALL, aa });
      expect(made.passOptions).toEqual([{ samples: 0 }]);
      expect(post.samples).toBe(0);
    }
  });

  it('moves between the non-multisampled tiers in place, and refuses a change of sample count', () => {
    const post = makePipeline();
    expect(post.setStructure({ ...ALL, aa: 'smaa' })).toBe(true);
    expect(post.setStructure(ALL)).toBe(true);
    expect(() => post.setStructure({ ...ALL, aa: 'msaa4' })).toThrow(/new pipeline/);

    const msaa = makePipeline({ ...ALL, aa: 'msaa4' });
    expect(msaa.setStructure({ ...ALL, aa: 'msaa4', bloom: false })).toBe(true);
    expect(() => msaa.setStructure({ ...ALL, aa: 'smaa' })).toThrow(/new pipeline/);
  });
});
