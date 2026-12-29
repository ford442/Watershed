import type { RendererPreference } from './types';
import { currentSearch, editQuery, queryParams } from '../config/queryFlags';
import { STORE_KEYS, storeGet, storeSet } from '../systems/persistence/store';

const STORAGE_KEY = STORE_KEYS.rendererPreference;
export function isRendererPreference(value: unknown): value is RendererPreference {
  return value === 'auto' || value === 'webgl' || value === 'webgpu';
}

/**
 * `?renderer=` → the debug panel's stored choice → `auto`.
 *
 * `auto` lets `rendererApi.ts` pick native WebGPU or WebGL2 per machine;
 * `webgl` forces the WebGL2 backend, `webgpu` asks for native WebGPU even past
 * the auto heuristics (three still falls back to WebGL2 with no adapter).
 */
export function parseRendererPreference(search = currentSearch()): RendererPreference {
  const raw = new URLSearchParams(search).get('renderer');
  if (isRendererPreference(raw)) return raw;

  if (typeof window !== 'undefined') {
    const stored = storeGet(STORAGE_KEY);
    if (isRendererPreference(stored)) return stored;
  }

  return 'auto';
}

export function syncRendererPreferenceToUrl(preference: RendererPreference): void {
  editQuery((params) => params.set('renderer', preference));
}

export function persistRendererPreference(preference: RendererPreference): void {
  if (typeof window === 'undefined') return;
  storeSet(STORAGE_KEY, preference); // never throws
  syncRendererPreferenceToUrl(preference);
}

/**
 * Visual capture harnesses (?screenshot=1 / ?capture=1) require preserveDrawingBuffer.
 * Never enable it outside those modes — it costs GPU memory and hurts performance.
 */
export function isVisualCaptureMode(search?: string): boolean {
  // The cached parse: temporal AA's gate asks every frame.
  const params = queryParams(search);
  return params.get('screenshot') === '1' || params.get('capture') === '1';
}

/**
 * True when software GL (SwiftShader, llvmpipe) is an acceptable backend.
 *
 * Production pins `failIfMajorPerformanceCaveat: true` above the `low` preset so
 * a software rasterizer cannot silently boot and read as a shipped GPU. The
 * visual-smoke harness and CI *do* run on SwiftShader, so they opt out
 * explicitly: `?screenshot=1` / `?capture=1` already mark a capture run, and
 * `?softwareGl=1` covers a manual or headless run that is not capturing.
 */
export function isSoftwareRendererAllowed(search?: string): boolean {
  const raw =
    search ?? (currentSearch());
  if (isVisualCaptureMode(raw)) return true;
  const params = new URLSearchParams(raw);
  return params.get('softwareGl') === '1';
}
