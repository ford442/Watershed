import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChoreJob } from './types';

const kernels = {
  REDUCE_WGSL: 'reduce kernel',
  HISTOGRAM_WGSL: 'histogram kernel',
  DOWNSAMPLE_WGSL: 'downsample kernel',
  BLUR_H_WGSL: 'blur kernel',
};

function fakeDevice() {
  const pass = {
    setPipeline: vi.fn(), setBindGroup: vi.fn(), dispatchWorkgroups: vi.fn(), end: vi.fn(),
  };
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createShaderModule: vi.fn(({ code }: { code: string }) => ({ code })),
    createComputePipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn() })),
    createBuffer: vi.fn(({ size }: { size: number }) => ({
      mapAsync: vi.fn().mockResolvedValue(undefined),
      getMappedRange: () => new ArrayBuffer(size),
      unmap: vi.fn(), destroy: vi.fn(),
    })),
    createBindGroup: vi.fn(),
    createCommandEncoder: vi.fn(() => ({
      beginComputePass: () => pass,
      copyBufferToBuffer: vi.fn(), finish: vi.fn(),
    })),
    queue: { writeBuffer: vi.fn(), submit: vi.fn() },
  };
  return { device, pass };
}

afterEach(() => {
  vi.doUnmock('./kernels.wgsl');
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe('lazy WebGPU chore kernels', () => {
  it('does not fetch kernels for CPU jobs, oversized textures or the kill switch', async () => {
    const imported = vi.fn(() => kernels);
    vi.doMock('./kernels.wgsl', imported);
    const { WebGpuChoreBackend } = await import('./webgpuBackend');
    const { device } = fakeDevice();
    const backend = new WebGpuChoreBackend(device as unknown as GPUDevice);
    await expect(backend.run({ op: 'grid-reduce', width: 1, height: 1, values: new Float32Array(1) })).resolves.toBeNull();
    const source = { createView: vi.fn() } as unknown as GPUTexture;
    await expect(backend.run({ op: 'grid-reduce', width: 8193, height: 1, source })).resolves.toBeNull();
    vi.stubGlobal('location', { search: '?no_gpu_compute' });
    await expect(backend.run({ op: 'grid-reduce', width: 1, height: 1, source })).resolves.toBeNull();
    expect(imported).not.toHaveBeenCalled();
    expect(device.createShaderModule).not.toHaveBeenCalled();
  });

  it('awaits the first fetch, then preserves every kernel and caches concurrent pipelines', async () => {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    const imported = vi.fn(async () => { await ready; return kernels; });
    vi.doMock('./kernels.wgsl', imported);
    const { WebGpuChoreBackend } = await import('./webgpuBackend');
    vi.stubGlobal('GPUBufferUsage', { COPY_DST: 1, MAP_READ: 2, STORAGE: 4, COPY_SRC: 8, UNIFORM: 16 });
    vi.stubGlobal('GPUMapMode', { READ: 1 });
    const { device, pass } = fakeDevice();
    const backend = new WebGpuChoreBackend(device as unknown as GPUDevice);
    const source = { createView: vi.fn() } as unknown as GPUTexture;
    const job: ChoreJob = { op: 'grid-reduce', width: 2, height: 2, source };
    const pending = [backend.run(job), backend.run(job)];
    await vi.waitFor(() => expect(imported).toHaveBeenCalledOnce());
    expect(device.createShaderModule).not.toHaveBeenCalled();
    expect(device.queue.submit).not.toHaveBeenCalled();
    release();
    const results = await Promise.all(pending);
    expect(results).toEqual([
      { kind: 'grid-reduce', min: 0, max: 0, mean: 0, count: 4 },
      { kind: 'grid-reduce', min: 0, max: 0, mean: 0, count: 4 },
    ]);
    for (const op of ['luma-histogram', 'downsample-2d', 'separable-blur'] as const) {
      await backend.run({ ...job, op, destWidth: 1, destHeight: 1 });
    }
    expect(device.createShaderModule.mock.calls.map(([args]) => args.code)).toEqual(Object.values(kernels));
    expect(device.createComputePipeline).toHaveBeenCalledTimes(4);
    expect(pass.dispatchWorkgroups).toHaveBeenCalledTimes(5);
  });

  it('lets the existing runtime fall back to CPU if the kernel chunk cannot load', async () => {
    vi.doMock('./kernels.wgsl', () => { throw new Error('kernel fetch failed'); });
    const { WebGpuChoreBackend } = await import('./webgpuBackend');
    const { createChoresRuntime } = await import('./runtime');
    const { device } = fakeDevice();
    const cpuRun = vi.fn().mockResolvedValue({ kind: 'grid-reduce', min: 1, max: 1, mean: 1, count: 1 });
    const runtime = createChoresRuntime([
      new WebGpuChoreBackend(device as unknown as GPUDevice),
      { backend: 'ts', canRun: () => true, declineReason: () => '', run: cpuRun },
    ]);
    const result = await runtime.runJob({
      op: 'grid-reduce', width: 1, height: 1,
      source: { createView: vi.fn() } as unknown as GPUTexture,
      values: new Float32Array([1]),
    });
    expect(result).toMatchObject({ ok: true, backend: 'ts', value: { mean: 1 } });
    expect(cpuRun).toHaveBeenCalledOnce();
    expect(device.createShaderModule).not.toHaveBeenCalled();
  });
});
