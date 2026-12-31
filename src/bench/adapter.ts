/** adapter.ts — the graphics adapter as the browser names it: all a report says of the machine (#683 A). */
import { nativeGpuDevice } from '../rendering/threeInternals';

const UNKNOWN = 'not disclosed by this browser';

export function describeAdapter(renderer: object | null): string {
  const device = nativeGpuDevice(renderer);
  if (device) {
    const info = (device as GPUDevice & { adapterInfo?: GPUAdapterInfo }).adapterInfo;
    return info?.description || [info?.vendor, info?.architecture].filter(Boolean).join(' ') || UNKNOWN;
  }
  const canvas = (renderer as { domElement?: HTMLCanvasElement } | null)?.domElement;
  // The renderer's own context: a canvas gives the one it has.
  const gl = canvas?.getContext('webgl2');
  if (!gl) return UNKNOWN;
  const unmasked = gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL;
  return String(gl.getParameter(unmasked ?? gl.RENDERER) || UNKNOWN);
}
