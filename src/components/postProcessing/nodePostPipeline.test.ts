import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { qualityToEffects } from '../../systems/settings/settingsDerive';
import { PARKED_SIZE, createNodePostPipeline, nodePostStructureKey, type NodePostStructure } from './nodePostPipeline';
import { DEFAULT_POST_TUNING, computePostFrameParams, createPostSmoothedState } from './postFrameParams';

const made = vi.hoisted(() => ({
  bloom: 0,
  ao: 0,
  smaa: 0,
  disposed: 0,
  /** `setSize` widths the passes were asked for: parking. */
  sized: [] as number[],
  /** False: `BloomNode` as three constructs it, before `setup` has made its blur materials. */
  bloomBuilt: true,
  passOptions: [] as Array<{ samples?: number } | undefined>,
}));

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
    const blurs = made.bloomBuilt ? [{ invSize: {} }] : [];
    return {
      rgb: {},
      _separableBlurMaterials: blurs,
      setSize: (width: number) => {
        if (!blurs[0]?.invSize) throw new TypeError("Cannot read properties of undefined (reading 'invSize')");
        made.sized.push(width);
      },
      dispose: () => (made.disposed += 1),
    };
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
  made.sized.length = 0;
  made.bloomBuilt = true;
  made.passOptions.length = 0;
});

describe('createNodePostPipeline', () => {
  it('builds only the expensive passes the structure asks for', () => {
    makePipeline({ bloom: true, ssao: false, godRays: false, chromatic: false, aa: 'none' });
    expect(made.bloom).toBe(1);
    expect(made.ao).toBe(0);
  });

  it('builds each structure once, and parks the targets of the one it leaves', () => {
    const post = makePipeline();
    const first = post.pipeline;
    expect(made.bloom).toBe(1);
    expect(post.setStructure(ALL)).toBe(false);
    expect(made.bloom).toBe(1);

    expect(post.setStructure({ ...ALL, ssao: false })).toBe(true);
    expect(post.pipeline).not.toBe(first);
    expect(made.bloom).toBe(2);
    expect(made.ao).toBe(1);
    expect(made.sized).toEqual([PARKED_SIZE]);

    // Back again: the same pipeline and passes, nothing built or disposed (#668 B).
    expect(post.setStructure(ALL)).toBe(true);
    expect(post.pipeline).toBe(first);
    expect(made.bloom).toBe(2);
    expect(made.ao).toBe(1);
    expect(made.disposed).toBe(0);

    post.dispose();
    // Both blooms, the GTAO and its denoise.
    expect(made.disposed).toBe(4);
  });

  it('parks around a bloom pass three has not built yet, whose setSize would throw', () => {
    made.bloomBuilt = false;
    const post = makePipeline();
    expect(() => post.setStructure({ ...ALL, ssao: false })).not.toThrow();
    expect(() => post.park()).not.toThrow();
    expect(made.sized).toEqual([]);
  });

  it('knows an unbuilt BloomNode by the field three names (r185)', () => {
    const source = readFileSync('node_modules/three/examples/jsm/tsl/display/BloomNode.js', 'utf8');
    expect(source).toContain('this._separableBlurMaterials = []');
    expect(source).toContain('this._separableBlurMaterials[ i ].invSize.value.set(');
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
        temporal: true,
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
    expect(nodePostStructureKey({ ...ALL, aa: 'traa' })).toBe('1111T');
  });

  it('switches SMAA live between graphs, with exactly one output transform', () => {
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

  it('gives only a pipeline built for it the temporal tier, which also serves the single-sample ones', () => {
    const plain = makePipeline();
    expect(plain.temporal).toBe(false);
    expect(() => plain.setStructure({ ...ALL, aa: 'traa' })).toThrow(/new pipeline/);

    const temporal = makePipeline({ ...ALL, aa: 'traa' });
    expect(temporal.temporal).toBe(true);
    expect(temporal.samples).toBe(0);
    // SMAA is not stacked on it, and the output transform stays the pipeline's.
    expect(made.smaa).toBe(0);
    expect(temporal.pipeline.outputColorTransform).toBe(true);
    expect(temporal.setStructure({ ...ALL, aa: 'smaa' })).toBe(true);
    expect(temporal.setStructure({ ...ALL, aa: 'traa' })).toBe(true);
    temporal.setRenderScale(0.5);
    expect(() => temporal.render()).not.toThrow();
    expect(() => temporal.park()).not.toThrow();
  });
});
