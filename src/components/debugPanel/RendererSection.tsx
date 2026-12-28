/**
 * Renderer — WebGPU auto / WebGL2: the active renderer and why, the adaptive
 * render-scale valve, what the renderer holds right now (#620 A.3: programs,
 * textures, render targets, geometries, sampled every 30 frames by
 * PerfCheckpointMonitor — a leak climbs here within seconds), the preference
 * toggle (#559 C, from `DebugPanel.tsx`; auto since #609).
 */
import React, { useSyncExternalStore } from 'react';
import { getRendererDiagnostics, subscribeRendererDiagnostics } from '../../rendering/rendererState';
import type { RendererPreference } from '../../rendering/types';
import type { RendererApiReason } from '../../rendering/rendererApi';
import { useQualityPreset, useRenderScale } from '../../systems/session/sessionStore';
import { RENDER_SCALE_MAX } from '../../rendering/renderScale';
import { canvasDprRange, deriveRendererContextOptions } from '../../rendering/deriveRendererContextOptions';
import type { PerfMetrics } from '../../debug/perfMetrics';
import { MetricRow, SectionTitle } from './primitives';

const count = (value: number | null) => (value === null ? 'not listed' : String(value));

/** Why the node renderer runs where it does — here, not in rendererApi.ts, to keep it off the entry chunk. */
const RENDERER_API_REASON_LABELS: Record<RendererApiReason, string> = {
  'query-webgl': 'forced by ?renderer=webgl',
  'query-webgpu': 'forced by ?renderer=webgpu',
  'query-webgpu-no-gpu': '?renderer=webgpu, but this browser has no navigator.gpu',
  'auto-webgpu': 'auto: hardware WebGPU adapter',
  'auto-no-gpu': 'auto: no navigator.gpu',
  'auto-no-adapter': 'auto: requestAdapter() returned null',
  'auto-fallback-adapter': 'auto: software (fallback) WebGPU adapter',
  'auto-probe-timeout': 'auto: adapter probe timed out',
  'auto-previous-failure': 'auto: the previous boot failed — WebGL2 this time',
  'auto-device-lost': 'auto: WebGPU device lost earlier this session',
  'auto-capture': 'auto: capture run keeps the WebGL2 baselines',
};

export function RendererSection({
  metrics,
  rendererPreference,
  onRendererPreferenceChange,
}: {
  metrics: Readonly<PerfMetrics>;
  rendererPreference: RendererPreference;
  onRendererPreferenceChange?: ((preference: RendererPreference) => void) | undefined;
}) {
  const qualityPreset = useQualityPreset();
  const renderScale = useRenderScale();
  const rendererDiagnostics = useSyncExternalStore(subscribeRendererDiagnostics, getRendererDiagnostics);

  return (
    <>
      <SectionTitle>Renderer — WebGPU (auto) / WebGL2</SectionTitle>
      <div style={{ marginBottom: 6, color: '#d0d0d0' }}>
        Active: <span style={{ color: '#9fd6ff' }}>{rendererDiagnostics.rendererName}</span>
        {rendererDiagnostics.rendererApiReason && (
          <div style={{ color: '#888', fontSize: 10 }}>
            {RENDERER_API_REASON_LABELS[rendererDiagnostics.rendererApiReason]}
          </div>
        )}
      </div>
      {/* The valve is the only graphics knob that moves on its own while the
          player is not looking at a menu — make it legible. */}
      <MetricRow
        label="Render scale"
        value={`${renderScale.toFixed(2)}x · DPR ≤ ${
          canvasDprRange(
            deriveRendererContextOptions(qualityPreset, {
              devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
              renderScale,
            }).dprCeiling,
          )[1]
        } (${qualityPreset})`}
        t={renderScale >= RENDER_SCALE_MAX ? 'ok' : 'warn'}
        hint="adaptive valve closed — frame time is over budget, resolution traded for headroom"
      />
      <div style={{ color: '#888', fontSize: 10, margin: '4px 0 2px' }}>Resources (live)</div>
      <MetricRow
        label="Programs"
        value={count(metrics.programs)}
        t="ok"
        hint="node pipelines; one linked program each on WebGL2"
      />
      <MetricRow label="Textures" value={String(metrics.textures)} t="ok" />
      <MetricRow
        label="Render targets"
        value={count(metrics.renderTargets)}
        t="ok"
        hint="bound and not disposed"
      />
      <MetricRow label="Geometries" value={String(metrics.geometries)} t="ok" />
      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
        {(['auto', 'webgpu', 'webgl'] as RendererPreference[]).map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => onRendererPreferenceChange?.(mode)}
            style={{
              flex: 1,
              padding: '4px 6px',
              borderRadius: 4,
              border: rendererPreference === mode
                ? '1px solid #6dde7a'
                : '1px solid rgba(255,255,255,0.18)',
              background: rendererPreference === mode
                ? 'rgba(109,222,122,0.15)'
                : 'rgba(255,255,255,0.04)',
              color: rendererPreference === mode ? '#6dde7a' : '#ccc',
              cursor: 'pointer',
              fontFamily: 'inherit',
              fontSize: 11,
            }}
          >
            {mode === 'auto' ? 'Auto' : mode === 'webgpu' ? 'WebGPU' : 'WebGL2'}
          </button>
        ))}
      </div>
      <div style={{ color: '#888', fontSize: 10, marginBottom: 4 }}>
        URL: <code>?renderer=auto</code> (default), <code>?renderer=webgpu</code> or{' '}
        <code>?renderer=webgl</code> (the node renderer's WebGL2 backend)
      </div>
    </>
  );
}
