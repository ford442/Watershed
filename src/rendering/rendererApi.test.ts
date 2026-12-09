import {
  decideRendererApi,
  pinSessionRendererApiToWebGl2,
  probeWebGpuAdapter,
  resetSessionRendererApi,
  reversedDepthFor,
  type GpuLike,
} from './rendererApi';

const gpuWith = (adapter: unknown): GpuLike => ({
  requestAdapter: () => Promise.resolve(adapter as never),
});
const HARDWARE = gpuWith({ info: { isFallbackAdapter: false } });

afterEach(() => resetSessionRendererApi());

describe('probeWebGpuAdapter', () => {
  it('classifies hardware, fallback (both spellings) and missing adapters', async () => {
    expect(await probeWebGpuAdapter(HARDWARE)).toBe('hardware');
    expect(await probeWebGpuAdapter(gpuWith({}))).toBe('hardware');
    expect(await probeWebGpuAdapter(gpuWith({ info: { isFallbackAdapter: true } }))).toBe('fallback');
    expect(await probeWebGpuAdapter(gpuWith({ isFallbackAdapter: true }))).toBe('fallback');
    expect(await probeWebGpuAdapter(gpuWith(null))).toBe('none');
  });

  it('treats a rejecting requestAdapter as no adapter', async () => {
    const gpu: GpuLike = { requestAdapter: () => Promise.reject(new Error('blocked')) };
    expect(await probeWebGpuAdapter(gpu)).toBe('none');
  });

  it('gives up after the timeout instead of holding the boot', async () => {
    vi.useFakeTimers();
    try {
      const gpu: GpuLike = { requestAdapter: () => new Promise(() => {}) };
      const result = probeWebGpuAdapter(gpu, { timeoutMs: 50 });
      await vi.advanceTimersByTimeAsync(50);
      expect(await result).toBe('timeout');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('decideRendererApi', () => {
  const base = { nativeAllowed: true, gpu: HARDWARE } as const;

  it('goes native on auto with a hardware adapter', async () => {
    expect(await decideRendererApi({ ...base, preference: 'auto' })).toEqual({
      api: 'webgpu',
      reason: 'auto-webgpu',
    });
  });

  it('honours ?renderer=webgl unconditionally', async () => {
    expect(await decideRendererApi({ ...base, preference: 'webgl' })).toEqual({
      api: 'webgl2',
      reason: 'query-webgl',
    });
  });

  it('lets ?renderer=webgpu skip the auto heuristics, but not a missing navigator.gpu', async () => {
    expect(
      await decideRendererApi({ ...base, preference: 'webgpu', previousFailure: 'context-lost', captureMode: true }),
    ).toEqual({ api: 'webgpu', reason: 'query-webgpu' });
    expect(await decideRendererApi({ ...base, gpu: null, preference: 'webgpu' })).toEqual({
      api: 'webgl2',
      reason: 'query-webgpu-no-gpu',
    });
  });

  it('keeps every preference on WebGL2 while the native gate is closed', async () => {
    for (const preference of ['auto', 'webgpu'] as const) {
      expect(await decideRendererApi({ ...base, nativeAllowed: false, preference })).toEqual({
        api: 'webgl2',
        reason: 'gate-closed',
      });
    }
  });

  it.each(['no-frame', 'context-lost', 'device-lost', 'renderer-throw'] as const)(
    'boots WebGL2 on auto after a %s boot',
    async (previousFailure) => {
      expect(await decideRendererApi({ ...base, preference: 'auto', previousFailure })).toEqual({
        api: 'webgl2',
        reason: 'auto-previous-failure',
      });
    },
  );

  it('stays on WebGL2 for the rest of the session after a device loss', async () => {
    pinSessionRendererApiToWebGl2();
    expect(await decideRendererApi({ ...base, preference: 'auto' })).toEqual({
      api: 'webgl2',
      reason: 'auto-device-lost',
    });
  });

  it('keeps capture runs on the WebGL2 backend the baselines were taken on', async () => {
    expect((await decideRendererApi({ ...base, preference: 'auto', captureMode: true })).reason).toBe('auto-capture');
  });

  it('reports why auto declined an adapter', async () => {
    const cases: Array<[GpuLike | null, string]> = [
      [null, 'auto-no-gpu'],
      [gpuWith(null), 'auto-no-adapter'],
      [gpuWith({ info: { isFallbackAdapter: true } }), 'auto-fallback-adapter'],
    ];
    for (const [gpu, reason] of cases) {
      expect(await decideRendererApi({ nativeAllowed: true, gpu, preference: 'auto' })).toEqual({
        api: 'webgl2',
        reason,
      });
    }
  });
});

describe('reversedDepthFor', () => {
  it('reverses depth on native WebGPU only', () => {
    expect(reversedDepthFor('webgpu')).toBe(true);
    // r185 getViewPosition (GTAO, denoise) unprojects WebGL depth as depth * 2 - 1.
    expect(reversedDepthFor('webgl2')).toBe(false);
  });
});
