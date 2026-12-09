/**
 * rendererApi.ts — which graphics API the node renderer runs on (#609 item 4).
 *
 * `WebGPURenderer` is the default renderer class; this decides whether it
 * negotiates native WebGPU or keeps its WebGL2 backend (`forceWebGL`).
 *
 *   ?renderer=webgl   → WebGL2, always.
 *   ?renderer=webgpu  → native WebGPU whenever `navigator.gpu` exists (three
 *                       still falls back to WebGL2 when no adapter comes back).
 *   auto (default)    → native WebGPU only when all of these hold:
 *                         - the previous boot of this tab did not fail
 *                           (`bootCrashGuard`: no-frame / context-lost /
 *                           device-lost / renderer-throw), and no device loss
 *                           happened earlier this session;
 *                         - this is not a capture run (`?screenshot=1`): the
 *                           visual-smoke baselines are WebGL2 frames;
 *                         - `navigator.gpu.requestAdapter()` answers within
 *                           `ADAPTER_PROBE_TIMEOUT_MS` with a hardware adapter
 *                           (`isFallbackAdapter` rejects SwiftShader / WARP).
 *
 * The probe only asks for an adapter; WebGPURenderer stays the session's only
 * `requestDevice()` caller (gpuChores adopt its device).
 *
 * Gameplay is untouched by the choice: the SWE solver is the WASM worker on
 * every renderer (#594 D.2b, `sweBackend.ts`) and nothing in src/systems reads
 * the graphics API, so a run and its replay give the same splits on either.
 */
import type { BootFailureReason } from './bootCrashGuard';
import type { RendererPreference } from './types';

export type RendererApi = 'webgpu' | 'webgl2';

export type RendererApiReason =
  | 'query-webgl'
  | 'query-webgpu'
  | 'query-webgpu-no-gpu'
  | 'auto-webgpu'
  | 'auto-no-gpu'
  | 'auto-no-adapter'
  | 'auto-fallback-adapter'
  | 'auto-probe-timeout'
  | 'auto-previous-failure'
  | 'auto-device-lost'
  | 'auto-capture'
  | 'gate-closed';

export interface RendererApiDecision {
  api: RendererApi;
  reason: RendererApiReason;
}

/** How long `auto` waits for an adapter before booting WebGL2. */
export const ADAPTER_PROBE_TIMEOUT_MS = 1500;

/** The slice of `GPUAdapter` the probe reads (`info` since Chrome 127, the flag before). */
interface ProbedAdapter {
  info?: { isFallbackAdapter?: boolean };
  isFallbackAdapter?: boolean;
}

export interface GpuLike {
  requestAdapter(options?: { powerPreference?: GPUPowerPreference }): Promise<ProbedAdapter | null>;
}

export type AdapterProbeResult = 'hardware' | 'fallback' | 'none' | 'timeout';

/** `navigator.gpu`, or null where WebGPU is not exposed (jsdom, Firefox stable, insecure origins). */
export function navigatorGpu(): GpuLike | null {
  if (typeof navigator === 'undefined') return null;
  const gpu = (navigator as Navigator & { gpu?: GpuLike }).gpu;
  return gpu ?? null;
}

/** Ask for an adapter, never throwing and never waiting longer than `timeoutMs`. */
export async function probeWebGpuAdapter(
  gpu: GpuLike,
  options: { timeoutMs?: number; powerPreference?: GPUPowerPreference } = {},
): Promise<AdapterProbeResult> {
  const timeoutMs = options.timeoutMs ?? ADAPTER_PROBE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const request = (async (): Promise<AdapterProbeResult> => {
    try {
      const adapter = await gpu.requestAdapter(
        options.powerPreference ? { powerPreference: options.powerPreference } : undefined,
      );
      if (!adapter) return 'none';
      const fallback = adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter ?? false;
      return fallback ? 'fallback' : 'hardware';
    } catch {
      return 'none';
    }
  })();
  try {
    return await Promise.race([request, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// ── Session pin ─────────────────────────────────────────────────────────────
// A device lost mid-session demotes every later Canvas of the page to WebGL2:
// the remount after a loss must not walk back into the device that just died.

let sessionWebGl2Pin = false;

export function pinSessionRendererApiToWebGl2(): void {
  sessionWebGl2Pin = true;
}

export function resetSessionRendererApi(): void {
  sessionWebGl2Pin = false;
}

export interface RendererApiInput {
  preference: RendererPreference;
  /** Native WebGPU allowed at all (`nativeWebgpuGate.ts`). */
  nativeAllowed: boolean;
  /** How the previous boot of this tab failed, or null. */
  previousFailure?: BootFailureReason | null;
  /** `?screenshot=1` / `?capture=1`. */
  captureMode?: boolean;
  /** Injected for tests; defaults to `navigator.gpu`. */
  gpu?: GpuLike | null;
  powerPreference?: GPUPowerPreference;
  timeoutMs?: number;
}

/** Decide the graphics API for the node renderer. Never throws. */
export async function decideRendererApi(input: RendererApiInput): Promise<RendererApiDecision> {
  const gpu = input.gpu !== undefined ? input.gpu : navigatorGpu();
  if (input.preference === 'webgl') return { api: 'webgl2', reason: 'query-webgl' };
  if (!input.nativeAllowed) return { api: 'webgl2', reason: 'gate-closed' };
  if (input.preference === 'webgpu') {
    return gpu
      ? { api: 'webgpu', reason: 'query-webgpu' }
      : { api: 'webgl2', reason: 'query-webgpu-no-gpu' };
  }

  if (sessionWebGl2Pin) return { api: 'webgl2', reason: 'auto-device-lost' };
  if (input.previousFailure) return { api: 'webgl2', reason: 'auto-previous-failure' };
  if (input.captureMode) return { api: 'webgl2', reason: 'auto-capture' };
  if (!gpu) return { api: 'webgl2', reason: 'auto-no-gpu' };

  const probe = await probeWebGpuAdapter(gpu, {
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.powerPreference ? { powerPreference: input.powerPreference } : {}),
  });
  switch (probe) {
    case 'hardware':
      return { api: 'webgpu', reason: 'auto-webgpu' };
    case 'fallback':
      return { api: 'webgl2', reason: 'auto-fallback-adapter' };
    case 'timeout':
      return { api: 'webgl2', reason: 'auto-probe-timeout' };
    default:
      return { api: 'webgl2', reason: 'auto-no-adapter' };
  }
}

/**
 * Reversed-Z (#609 item 5): near → 1, far → 0, float depth precision spent
 * where the canyon needs it. Native WebGPU only. On three's WebGL2 node backend
 * it rides `EXT_clip_control` (`ZERO_TO_ONE`), but r185's `getViewPosition`
 * (GTAO, denoise) still unprojects WebGL depth as `depth * 2 - 1`, so AO would
 * reconstruct the wrong positions there.
 */
export function reversedDepthFor(api: RendererApi): boolean {
  return api === 'webgpu';
}
