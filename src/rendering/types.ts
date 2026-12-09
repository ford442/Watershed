import type { MaterialBackend } from './materialBackend';
import type { RendererApiReason } from './rendererApi';

/**
 * Requested graphics API via `?renderer=` or the debug UI. `auto` (the default
 * since #609) picks native WebGPU when the adapter probe passes and the
 * previous boot did not fail, WebGL2 otherwise (`rendererApi.ts`).
 */
export type RendererPreference = 'auto' | 'webgl' | 'webgpu';

/** Actual GPU backend after initialization (WebGPURenderer may fall back to WebGL2). */
export type ActiveRendererBackend = 'webgl' | 'webgl2-fallback' | 'webgpu';

export interface RendererDiagnostics {
  preference: RendererPreference;
  activeBackend: ActiveRendererBackend;
  rendererName: string;
  webgpuAvailable: boolean;
  /** Material implementation actually in use ('glsl' legacy, 'tsl' NodeMaterial). */
  materialBackend: MaterialBackend;
  /** Why the node renderer is on native WebGPU or WebGL2 (`rendererApi.ts`); null on GLSL. */
  rendererApiReason: RendererApiReason | null;
}
