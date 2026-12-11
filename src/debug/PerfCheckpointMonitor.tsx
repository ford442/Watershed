/**
 * PerfCheckpointMonitor — R3F component (must live inside <Canvas>)
 *
 * Samples renderer stats and memory every 30 frames and pushes them
 * to the module-level perfMetrics store so the DOM DebugPanel can read them:
 * draw calls, triangles, geometries, textures, programs and render targets
 * (#620 A.3 — counts read off the renderer, nothing allocated per frame).
 * Renders nothing (returns null).
 */

import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { updatePerfMetrics } from './perfMetrics';
import { getFrameRenderInfo } from '../rendering/frameRenderInfo';
import { usedJsHeapBytes } from '../utils/heapMemory';
import { installLiveRenderTargets } from '../rendering/liveRenderTargets';
import { readRendererResources } from '../rendering/rendererResources';

const SAMPLE_INTERVAL = 30; // frames between metric snapshots

export default function PerfCheckpointMonitor() {
  const { gl } = useThree();
  const frameCount = useRef(0);
  const lastTimestamp = useRef<number>(performance.now());
  const frameAccumMs = useRef(0);

  // #620 A.3: the live render-target count for F3 (the trace has its own, cumulative).
  useEffect(() => installLiveRenderTargets(gl), [gl]);

  useFrame((_, delta) => {
    frameAccumMs.current += delta * 1000; // delta is in seconds
    frameCount.current += 1;

    if (frameCount.current >= SAMPLE_INTERVAL) {
      const avgFrameMs = frameAccumMs.current / SAMPLE_INTERVAL;
      const fps = avgFrameMs > 0 ? Math.round(1000 / avgFrameMs) : 0;

      const resources = readRendererResources(gl);
      const memMB = (() => {
        try {
          // Chrome-only performance.memory API
          const bytes = usedJsHeapBytes();
          return bytes !== null ? Math.round(bytes / 1_048_576) : 0;
        } catch {
          return 0;
        }
      })();

      updatePerfMetrics({
        // Whole-frame totals (every pass), not `info.render` mid-frame.
        drawCalls: getFrameRenderInfo().calls,
        triangles: getFrameRenderInfo().triangles,
        geometries: resources?.geometries ?? 0,
        textures: resources?.textures ?? 0,
        programs: resources?.programs ?? null,
        renderTargets: resources?.renderTargets ?? null,
        frameTimeMs: Math.round(avgFrameMs * 10) / 10,
        fps,
        memoryMB: memMB,
      });

      frameCount.current = 0;
      frameAccumMs.current = 0;
      lastTimestamp.current = performance.now();
    }
  });

  return null;
}
