import { useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { resolveParticleGpu, type ParticleGpu } from './particleComputeGate';

/**
 * This Canvas's GPU particle path, or null for the CPU / WASM one
 * (`particleComputeGate.ts`). Stable for the renderer's life: a host picks its
 * path once per mount, and a renderer change remounts the scene anyway.
 */
export function useParticleGpu(): ParticleGpu | null {
  const gl = useThree((state) => state.gl);
  return useMemo(() => resolveParticleGpu(gl), [gl]);
}
