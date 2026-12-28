import { readRendererProgramLabels, readRendererResources } from './rendererResources';
import { getSceneRenderer, setSceneRenderer } from './sceneRendererSlot';

describe('readRendererResources (#620 A.2 / A.3)', () => {
  const nodeRenderer = () => ({
    isWebGPURenderer: true,
    info: { memory: { textures: 7, geometries: 12 } },
    _pipelines: {
      caches: new Map<string, object>([
        ['a', { vertexProgram: { name: 'RTT' }, fragmentProgram: { name: 'RTT' } }],
        ['b', { cacheKey: '101,102' }],
      ]),
    },
  });

  afterEach(() => setSceneRenderer(null));

  it('reads programs, textures and geometries off the renderer', () => {
    expect(readRendererResources(nodeRenderer())).toEqual({ programs: 2, textures: 7, geometries: 12, renderTargets: null });
    expect(readRendererProgramLabels(nodeRenderer())).toEqual([
      expect.stringMatching(/^RTT\+RTT#\d+$/),
      expect.stringMatching(/^101,102#\d+$/),
    ]);
  });

  it('keeps a pipeline\'s label while it lives, and relabels one built again (#668 B)', () => {
    const renderer = nodeRenderer();
    const first = readRendererProgramLabels(renderer)!;
    expect(readRendererProgramLabels(renderer)).toEqual(first);
    renderer._pipelines.caches.set('a', { vertexProgram: { name: 'RTT' }, fragmentProgram: { name: 'RTT' } });
    const rebuilt = readRendererProgramLabels(renderer)!;
    expect(rebuilt[0]).not.toBe(first[0]);
    expect(rebuilt[1]).toBe(first[1]);
  });

  it('defaults to the scene renderer slot, and is null without one', () => {
    expect(getSceneRenderer()).toBeNull();
    expect(readRendererResources()).toBeNull();
    expect(readRendererProgramLabels()).toBeNull();
    setSceneRenderer(nodeRenderer());
    expect(readRendererResources()?.programs).toBe(2);
  });

  it('reports programs as null on a renderer that does not list them', () => {
    expect(readRendererResources({ info: { memory: { textures: 1, geometries: 2 } } })).toEqual({
      programs: null,
      textures: 1,
      geometries: 2,
      renderTargets: null,
    });
  });
});
