/**
 * wgslSwePipelines — shader module, bind-group layout and the compute
 * pipelines of the WGSL SWE twin (WgslSweSim.ts split), plus the WebGPU flag
 * literals and the `Clock` layout constants the sim shares with swe.wgsl.
 */
import sweWgslSource from './swe.wgsl?raw';

/** `Clock` in swe.wgsl: maxSpeedBits u32 @0, remaining f32 @4, owed f32 @8, pad @12. */
export const CLOCK_BYTES = 16;
export const CLOCK_OWED_BYTE = 8;
export const CLOCK_OWED_FLOAT = CLOCK_OWED_BYTE / 4;

export type EntryPoint =
  | 'add_surface'
  | 'lift'
  | 'update'
  | 'advance_clock'
  | 'settle_clock'
  | 'apply_events'
  | 'pack_surface'
  | 'scroll';
const ENTRY_POINTS: readonly EntryPoint[] = [
  'add_surface',
  'lift',
  'update',
  'advance_clock',
  'settle_clock',
  'apply_events',
  'pack_surface',
  'scroll',
];

// WebGPU usage flags as literals: the GPUBufferUsage globals are absent under
// jsdom / Node, and these values are fixed by the spec.
export const USAGE = {
  MAP_READ: 0x0001,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
} as const;
export const SHADER_STAGE_COMPUTE = 0x4;
export const MAP_MODE_READ = 0x0001;


/**
 * Build the pipelines. Rejects when the device refuses the shader or a
 * pipeline, so the caller can fall back to WASM before anything has stepped.
 */
export async function createSwePipelines(
  device: GPUDevice,
): Promise<{ bindGroupLayout: GPUBindGroupLayout; pipelines: Record<EntryPoint, GPUComputePipeline> }> {
  device.pushErrorScope('validation');
  const module = device.createShaderModule({ label: 'swe.wgsl', code: sweWgslSource });
  const bindGroupLayout = device.createBindGroupLayout({
    label: 'swe',
    entries: [
      { binding: 0, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 4, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'uniform' } },
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
  const pipelines = {} as Record<EntryPoint, GPUComputePipeline>;
  for (const entryPoint of ENTRY_POINTS) {
    pipelines[entryPoint] = device.createComputePipeline({
      label: `swe:${entryPoint}`,
      layout,
      compute: { module, entryPoint },
    });
  }
  const validation = await device.popErrorScope();
  if (validation) {
    throw new Error(`WgslSweSim: swe.wgsl rejected by the device: ${validation.message}`);
  }
  return { bindGroupLayout, pipelines };
}
