import type { WaterfallParticlesProps } from './types';
import { useParticleGpu } from '../../rendering/compute/useParticleGpu';
import WaterfallParticlesCompute from './WaterfallParticlesCompute';

/**
 * A waterfall's spray: the chute lives on the GPU (`WaterfallParticlesCompute`,
 * #595 A.1). A renderer without `compute` (only a test double — every
 * production renderer has it) draws no spray.
 */
export default function WaterfallParticles(props: WaterfallParticlesProps) {
  const gpu = useParticleGpu();
  return gpu ? <WaterfallParticlesCompute {...props} gpu={gpu} /> : null;
}
