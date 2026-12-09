/**
 * Native WebGPU (`forceWebGL: false`) is allowed only when every residual
 * GLSL host is gone AND the JSM post stack has a node-capable path.
 *
 * Residual construction sites are listed in scripts/glsl-hosts-allowlist.json.
 * The post stack's node twin landed in epic #434 B2
 * (src/components/postProcessing/nodePostPipeline.ts), so both halves hold and
 * `rendererApi.ts` may pick native WebGPU (`auto`, `?renderer=webgpu`). Adding a
 * residual host back closes the gate again and pins the node renderer to WebGL2.
 */
import allowlist from '../../scripts/glsl-hosts-allowlist.json';

export const POST_STACK_PORTED = true;

export function residualGlslHostCount(): number {
  return (allowlist.hosts as Array<{ kind: string }>).filter((h) => h.kind === 'residual').length;
}

export function canEnableNativeWebgpu(): boolean {
  return POST_STACK_PORTED && residualGlslHostCount() === 0;
}
