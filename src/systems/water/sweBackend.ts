/**
 * sweBackend — which solver steps the one live SWE field (#391 Phase D, #435,
 * #455).
 *
 *   wasm-worker — the C++ HLL stepper (emscripten/swe.cpp) in the sim worker
 *                 (src/sim/). The default on every renderer backend, native
 *                 WebGPU included (#594 D.2b).
 *   wasm-main   — the same stepper on the main thread. `?simWorker=0`, no
 *                 `Worker`, the sim worker failed its handshake, or a
 *                 scripted / replay run (`?input=script:`, `?replay=`): its
 *                 field, worker tiles and hull link then land on the frame
 *                 clock, not a message later at wall-clock time, so two runs
 *                 of one script step the same world.
 *   wgsl        — the WGSL twin (swe.wgsl / WgslSweSim.ts) on the renderer's
 *                 own GPUDevice, on the main thread (it needs that device, and
 *                 the worker must never request a second one). Opt-in only:
 *                 `?swe=wgsl` on a native-WebGPU boot.
 *
 * Why WGSL is opt-in (#594 D.2b): this is the *gameplay* field — water forces,
 * splits and the frames a ghost records all read it. The WASM stepper is the
 * bit-exact one that replays (`scripted-run` → `wasm-main`) and `pnpm
 * test:campaign` run; the WGSL twin matches it only to the parity tolerance of
 * `pnpm test:wgsl`. While native WebGPU needed two flags that was a handful of
 * sessions. With WebGPU negotiated automatically it would be most Chrome
 * players, recording ghosts and splits off a solver nothing replays. So the
 * renderer backend never picks the solver; the GPU's place is a visual field
 * over this one (#595 C).
 *
 * Resolved once per session and memoized: a session never steps both. The
 * decision needs the renderer's device, so the first call must come after the
 * Canvas `gl` factory has registered it (WaterForceSystem mounts inside the
 * Canvas, which guarantees that). gpu-chores share the same device and still
 * never step water.
 */
import { getSessionGpuDevice } from '../../rendering/gpuChores/device';
import { isClockedRun } from '../../input/fixedClock';
import { isScriptedInputMode } from '../../input/scriptedRun';
import { currentSearch } from '../../config/queryFlags';

export type SweSimBackend = 'wasm-worker' | 'wasm-main' | 'wgsl';

export type SweBackendReason =
  /** The default: the deterministic C++ stepper, whatever the renderer. */
  | 'default-wasm'
  | 'query-wasm'
  /** `?swe=wgsl` on a native-WebGPU device that meets the kernels' limits. */
  | 'query-wgsl'
  | 'no-webgpu-device'
  | 'device-limits'
  | 'wgsl-init-failed'
  | 'sim-worker-off'
  | 'scripted-run'
  /** A clocked run (the league's, a race: input/fixedClock.ts): the field steps in the frame, for that run only. */
  | 'clocked-run'
  | 'no-worker'
  | 'sim-worker-failed';

export interface SweBackendDecision {
  backend: SweSimBackend;
  reason: SweBackendReason;
}

export interface SweBackendInputs {
  /** The session device the renderer registered; null on a WebGL2 backend. */
  device: Pick<GPUDevice, 'limits'> | null;
  /**
   * Query string; `?swe=wgsl` opts into the WGSL twin (native WebGPU only),
   * `?swe=wasm` spells out the default, and `?simWorker=0` keeps the C++
   * stepper on the main thread (kill switch).
   */
  search?: string;
  /** `typeof Worker === 'function'` — false under Node / jsdom. */
  workerAvailable?: boolean;
}

/** Storage buffers the WGSL kernels bind per stage (field, scratch, max). */
const WGSL_STORAGE_BUFFERS = 3;

/** The C++ stepper: in the sim worker unless switched off or impossible. */
function wasmStepper(inputs: SweBackendInputs, params: URLSearchParams, reason: SweBackendReason): SweBackendDecision {
  if (params.get('simWorker') === '0') return { backend: 'wasm-main', reason: 'sim-worker-off' };
  if (!inputs.workerAvailable) return { backend: 'wasm-main', reason: 'no-worker' };
  return { backend: 'wasm-worker', reason };
}

/** Pure decision — `resolveSweSimBackend()` feeds it the live session state. */
export function chooseSweSimBackend(inputs: SweBackendInputs): SweBackendDecision {
  const params = new URLSearchParams(inputs.search ?? '');
  if (isScriptedInputMode(inputs.search ?? '')) return { backend: 'wasm-main', reason: 'scripted-run' };
  const requested = params.get('swe');
  if (requested === 'wasm') return wasmStepper(inputs, params, 'query-wasm');
  if (requested !== 'wgsl') return wasmStepper(inputs, params, 'default-wasm');
  // `?swe=wgsl` — honoured only where the twin can actually run.
  if (!inputs.device) return wasmStepper(inputs, params, 'no-webgpu-device');
  const limits = inputs.device.limits;
  if (limits.maxStorageBuffersPerShaderStage < WGSL_STORAGE_BUFFERS || limits.maxComputeWorkgroupSizeX < 64) {
    return wasmStepper(inputs, params, 'device-limits');
  }
  return { backend: 'wgsl', reason: 'query-wgsl' };
}

// run-state: session — the SWE backend the page settled on
let resolved: SweBackendDecision | null = null;

const CLOCKED_RUN: SweBackendDecision = { backend: 'wasm-main', reason: 'clocked-run' };

/**
 * The session's SWE backend, decided on first call and fixed afterwards — except under a clocked
 * run, which steps its own field on the main thread and leaves the session's choice as it was.
 */
export function resolveSweSimBackend(): SweSimBackend {
  return resolveSweSimBackendDecision().backend;
}

export function resolveSweSimBackendDecision(): SweBackendDecision {
  if (isClockedRun()) return CLOCKED_RUN;
  if (!resolved) {
    resolved = chooseSweSimBackend({
      device: getSessionGpuDevice(),
      search: currentSearch(),
      workerAvailable: typeof Worker === 'function',
    });
  }
  return resolved;
}

/**
 * Fall back to the main-thread WASM stepper when the WGSL pipelines fail to
 * build. Only legal before the WGSL field has stepped — callers demote from the
 * creation failure path, so the session still only ever steps one backend.
 */
export function demoteSweSimBackendToWasm(): SweBackendDecision {
  resolved = { backend: 'wasm-main', reason: 'wgsl-init-failed' };
  return resolved;
}

/**
 * Fall back to the main-thread stepper when the sim worker cannot be built or
 * misses its handshake. Same rule: only before the worker field has stepped.
 */
export function demoteSweSimBackendToWasmMain(): SweBackendDecision {
  resolved = { backend: 'wasm-main', reason: 'sim-worker-failed' };
  return resolved;
}

/** Test seam. */
export function resetSweSimBackendForTests(): void {
  resolved = null;
}
