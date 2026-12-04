/**
 * The `gpu-chores` WebGPU lane's dispatch: kernels, pipelines, readback (#597 E —
 * off the boot path). Only a native-WebGPU session with compute ever runs a job
 * here, so WebGpuChoreBackend (sync `canRun`, in the entry) loads this on its first.
 */

import { BLUR_H_WGSL, DOWNSAMPLE_WGSL, HISTOGRAM_WGSL, REDUCE_WGSL } from './kernels.wgsl';
import { HISTOGRAM_BINS, type ChoreJob, type ChoreOutput } from './types';

/** Compiled pipelines, one per kernel, owned by the backend instance. */
export interface WebGpuPipelineCache {
  reduce?: GPUComputePipeline;
  hist?: GPUComputePipeline;
  down?: GPUComputePipeline;
  blur?: GPUComputePipeline;
}

interface Gpu {
  device: GPUDevice;
  cache: WebGpuPipelineCache;
}

function createPipeline(device: GPUDevice, code: string): GPUComputePipeline {
  const module = device.createShaderModule({ code });
  return device.createComputePipeline({
    layout: 'auto',
    compute: { module, entryPoint: 'main' },
  });
}

async function readbackF32(device: GPUDevice, src: GPUBuffer, floatCount: number): Promise<Float32Array> {
  const bytes = floatCount * 4;
  const staging = device.createBuffer({
    size: bytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(src, 0, staging, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const data = new Float32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();
  return data;
}

async function readbackU32(device: GPUDevice, src: GPUBuffer, count: number): Promise<Uint32Array> {
  const bytes = count * 4;
  const staging = device.createBuffer({
    size: bytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(src, 0, staging, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const data = new Uint32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();
  return data;
}

const KERNELS = { reduce: REDUCE_WGSL, hist: HISTOGRAM_WGSL, down: DOWNSAMPLE_WGSL, blur: BLUR_H_WGSL } as const;

function pipelineFor(gpu: Gpu, kind: keyof WebGpuPipelineCache): GPUComputePipeline {
  return (gpu.cache[kind] ??= createPipeline(gpu.device, KERNELS[kind]));
}

async function runReduce(gpu: Gpu, source: GPUTexture, width: number, height: number): Promise<ChoreOutput> {
  const pipeline = pipelineFor(gpu, 'reduce');
  const outBuf = gpu.device.createBuffer({
    size: 12,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const uniform = gpu.device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  gpu.device.queue.writeBuffer(uniform, 0, new Uint32Array([width, height, 0, 0]));
  const bindGroup = gpu.device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: source.createView() },
      { binding: 1, resource: { buffer: outBuf } },
      { binding: 2, resource: { buffer: uniform } },
    ],
  });
  const encoder = gpu.device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(1);
  pass.end();
  gpu.device.queue.submit([encoder.finish()]);
  const data = await readbackF32(gpu.device, outBuf, 3);
  outBuf.destroy();
  uniform.destroy();
  return {
    kind: 'grid-reduce',
    min: data[0],
    max: data[1],
    mean: data[2],
    count: width * height,
  };
}

async function runHistogram(
  gpu: Gpu,
  source: GPUTexture,
  width: number,
  height: number,
  rangeMin?: number,
  rangeMax?: number,
): Promise<ChoreOutput> {
  const pipeline = pipelineFor(gpu, 'hist');
  const binsBuf = gpu.device.createBuffer({
    size: HISTOGRAM_BINS * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  gpu.device.queue.writeBuffer(binsBuf, 0, new Uint32Array(HISTOGRAM_BINS));
  const uniform = gpu.device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const u32 = new Uint32Array([width, height, 0, 0]);
  const f32 = new Float32Array(u32.buffer);
  f32[2] = rangeMin ?? 0;
  f32[3] = rangeMax ?? 1;
  gpu.device.queue.writeBuffer(uniform, 0, u32);
  const bindGroup = gpu.device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: source.createView() },
      { binding: 1, resource: { buffer: binsBuf } },
      { binding: 2, resource: { buffer: uniform } },
    ],
  });
  const encoder = gpu.device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
  pass.end();
  gpu.device.queue.submit([encoder.finish()]);
  const bins = await readbackU32(gpu.device, binsBuf, HISTOGRAM_BINS);
  binsBuf.destroy();
  uniform.destroy();
  let count = 0;
  for (let i = 0; i < bins.length; i += 1) count += bins[i];
  return { kind: 'luma-histogram', bins, count };
}

async function runDownsample(
  gpu: Gpu,
  source: GPUTexture,
  srcW: number,
  srcH: number,
  destW: number,
  destH: number,
): Promise<ChoreOutput> {
  const pipeline = pipelineFor(gpu, 'down');
  const destCount = destW * destH;
  const destBuf = gpu.device.createBuffer({
    size: destCount * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const uniform = gpu.device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  gpu.device.queue.writeBuffer(uniform, 0, new Uint32Array([srcW, srcH, destW, destH]));
  const bindGroup = gpu.device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: source.createView() },
      { binding: 1, resource: { buffer: destBuf } },
      { binding: 2, resource: { buffer: uniform } },
    ],
  });
  const encoder = gpu.device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(destW / 8), Math.ceil(destH / 8));
  pass.end();
  gpu.device.queue.submit([encoder.finish()]);
  const values = await readbackF32(gpu.device, destBuf, destCount);
  destBuf.destroy();
  uniform.destroy();
  return { kind: 'downsample-2d', values, width: destW, height: destH };
}

async function runBlur(gpu: Gpu, source: GPUTexture, width: number, height: number): Promise<ChoreOutput> {
  const pipeline = pipelineFor(gpu, 'blur');
  const destBuf = gpu.device.createBuffer({
    size: width * height * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const uniform = gpu.device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  gpu.device.queue.writeBuffer(uniform, 0, new Uint32Array([width, height, 0, 0]));
  const bindGroup = gpu.device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: source.createView() },
      { binding: 1, resource: { buffer: destBuf } },
      { binding: 2, resource: { buffer: uniform } },
    ],
  });
  const encoder = gpu.device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
  pass.end();
  gpu.device.queue.submit([encoder.finish()]);
  const values = await readbackF32(gpu.device, destBuf, width * height);
  destBuf.destroy();
  uniform.destroy();
  return { kind: 'separable-blur', values, width, height };
}

/** Run one job on the device (the caller checked `canRun`). */
export async function runWebGpuChore(
  device: GPUDevice,
  cache: WebGpuPipelineCache,
  job: ChoreJob,
  source: GPUTexture,
): Promise<ChoreOutput | null> {
  const gpu: Gpu = { device, cache };
  switch (job.op) {
    case 'grid-reduce':
      return runReduce(gpu, source, job.width, job.height);
    case 'luma-histogram':
      return runHistogram(gpu, source, job.width, job.height, job.rangeMin, job.rangeMax);
    case 'downsample-2d':
      return runDownsample(gpu, source, job.width, job.height, job.destWidth, job.destHeight);
    case 'separable-blur':
      return runBlur(gpu, source, job.width, job.height);
    default:
      return null;
  }
}
