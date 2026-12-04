/**
 * `gpu-chores` WebGPU lane. Adopts a session GPUDevice — never requestDevice().
 *
 * `canRun` requires a GPUTexture source. CPU Float32Array jobs stay on wasm/ts
 * so we do not upload SWE's already-resident heap view just to reduce it.
 */

import { lazyModule } from '../../utils/lazyModule';
import {
  canAnalyzeTexture,
  detectGpuComputeSupport,
  isGpuComputeDisabledByFlag,
  type GpuComputeSupport,
} from './support';
import type { ChoreBackend, ChoreBackendImpl, ChoreJob, ChoreOutput } from './types';
import type { WebGpuPipelineCache } from './webgpuDispatch';

// Kernels, pipelines and readback load with the first native-GPU job (#597 E: off the boot path).
const dispatchModule = lazyModule(() => import('./webgpuDispatch'));

export class WebGpuChoreBackend implements ChoreBackendImpl {
  readonly backend: ChoreBackend = 'webgpu';

  private readonly device: GPUDevice;
  private readonly support: GpuComputeSupport;
  private pipelines: WebGpuPipelineCache = {};

  constructor(device: GPUDevice) {
    this.device = device;
    this.support = detectGpuComputeSupport(device);
  }

  canRun(job: ChoreJob): boolean {
    if (isGpuComputeDisabledByFlag()) return false;
    if (!this.support.available) return false;
    if (!job.source) return false;
    return canAnalyzeTexture(this.support, job.width, job.height);
  }

  declineReason(job: ChoreJob): string {
    if (isGpuComputeDisabledByFlag()) return this.support.reason ?? 'Disabled by ?no_gpu_compute';
    if (!this.support.available) return this.support.reason ?? 'WebGPU compute unavailable';
    if (!job.source) return 'No GPU texture source';
    if (!canAnalyzeTexture(this.support, job.width, job.height)) {
      return 'Texture exceeds device maxTextureDimension2D';
    }
    return 'Unavailable';
  }

  async run(job: ChoreJob): Promise<ChoreOutput | null> {
    if (!this.canRun(job) || !job.source) return null;
    const { runWebGpuChore } = await dispatchModule.load();
    return runWebGpuChore(this.device, this.pipelines, job, job.source);
  }

  destroy(): void {
    this.pipelines = {};
  }
}
