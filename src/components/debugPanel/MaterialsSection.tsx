/**
 * Materials — TSL (default) / GLSL (escape hatch): the active backend, the
 * toggle, and how often this device has used the GLSL escape hatch (#609).
 */
import React, { useSyncExternalStore } from 'react';
import { getRendererDiagnostics, subscribeRendererDiagnostics } from '../../rendering/rendererState';
import {
  MATERIAL_BACKEND_REASON_LABELS,
  requestedMaterialBackend,
  type MaterialBackend,
} from '../../rendering/materialBackend';
import { readGlslEscapeHatch } from '../../rendering/glslEscapeHatch';
import { MetricRow, SectionTitle } from './primitives';

export function MaterialsSection({
  materialBackend,
  onMaterialBackendChange,
}: {
  materialBackend: MaterialBackend;
  onMaterialBackendChange?: (backend: MaterialBackend) => void;
}) {
  const rendererDiagnostics = useSyncExternalStore(subscribeRendererDiagnostics, getRendererDiagnostics);
  // Re-read on every diagnostics change: a renderer fallback pins the session
  // to glsl just before it publishes `materialBackend: 'glsl'`.
  const requestedBackend = requestedMaterialBackend();
  const escapeHatch = readGlslEscapeHatch();

  return (
    <>
      <SectionTitle>Materials — TSL (default) / GLSL (escape hatch)</SectionTitle>
      <MetricRow
        label="Active backend"
        value={rendererDiagnostics.materialBackend}
        t={rendererDiagnostics.materialBackend === requestedBackend.backend ? 'ok' : 'warn'}
        hint={
          rendererDiagnostics.materialBackend === requestedBackend.backend
            ? MATERIAL_BACKEND_REASON_LABELS[requestedBackend.reason]
            : 'requested TSL but the node renderer or material could not be built'
        }
      />
      <MetricRow
        label="GLSL boots (device)"
        value={String(escapeHatch.total)}
        t={escapeHatch.total === 0 ? 'ok' : 'warn'}
        hint={
          escapeHatch.lastReason
            ? `last: ${MATERIAL_BACKEND_REASON_LABELS[escapeHatch.lastReason]}`
            : 'the legacy backend has not been needed here'
        }
      />
      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
        {(['tsl', 'glsl'] as MaterialBackend[]).map((backend) => (
          <button
            key={backend}
            type="button"
            onClick={() => onMaterialBackendChange?.(backend)}
            style={{
              flex: 1,
              padding: '4px 6px',
              borderRadius: 4,
              border: materialBackend === backend
                ? '1px solid #6dde7a'
                : '1px solid rgba(255,255,255,0.18)',
              background: materialBackend === backend
                ? 'rgba(109,222,122,0.15)'
                : 'rgba(255,255,255,0.04)',
              color: materialBackend === backend ? '#6dde7a' : '#ccc',
              cursor: 'pointer',
              fontFamily: 'inherit',
              fontSize: 11,
            }}
          >
            {backend.toUpperCase()}
          </button>
        ))}
      </div>
      <div style={{ fontSize: 10, color: '#888', marginBottom: 6 }}>
        URL: <code>?material=tsl</code> (default: NodeMaterial on WebGPURenderer) or{' '}
        <code>?material=glsl</code> (legacy WebGLRenderer; kept one release, counted)
      </div>
    </>
  );
}
