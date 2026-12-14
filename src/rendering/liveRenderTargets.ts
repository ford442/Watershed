/**
 * liveRenderTargets — how many render targets the renderer holds right now
 * (#620 A.3, the F3 panel's "Render targets" row).
 *
 * `traceRenderTargets.ts` counts targets *first bound* — cumulative, for the
 * trace's allocation gate. A leak shows in F3 only as a live count, so this one
 * also listens for each target's `dispose` event. A target is counted from its
 * first `setRenderTarget` (the allocation point WebGL and WebGPU share) until
 * it is disposed; a target bound again after its dispose counts again, as the
 * renderer re-allocates it.
 *
 * Installed by the `?debug=1` PerfCheckpointMonitor only: one WeakSet lookup
 * per `setRenderTarget` call (a handful per frame), nothing allocated after a
 * target's first bind.
 */
import type * as THREE from 'three';

type BindingRenderer = {
  setRenderTarget(target: THREE.RenderTarget | null, activeCubeFace?: number, activeMipmapLevel?: number): void;
};

let live = 0;
let installs = 0;

/** Render targets bound and not yet disposed since `installLiveRenderTargets`; null when not installed. */
export function liveRenderTargetCount(): number | null {
  return installs > 0 ? live : null;
}

/** Wrap `renderer.setRenderTarget`. Returns the uninstall. */
export function installLiveRenderTargets(rendererValue: object): () => void {
  const renderer = rendererValue as BindingRenderer;
  const original = renderer.setRenderTarget;
  const counted = new WeakSet<THREE.RenderTarget>();
  const onDispose = (event: { target: THREE.RenderTarget }) => {
    const target = event.target;
    target.removeEventListener('dispose', onDispose);
    if (counted.delete(target)) live -= 1;
  };
  installs += 1;
  live = 0;
  const wrapped = function (
    this: BindingRenderer,
    target: THREE.RenderTarget | null,
    activeCubeFace?: number,
    activeMipmapLevel?: number,
  ) {
    if (target && !counted.has(target)) {
      counted.add(target);
      live += 1;
      target.addEventListener('dispose', onDispose);
    }
    return original.call(this, target, activeCubeFace, activeMipmapLevel);
  };
  renderer.setRenderTarget = wrapped;
  return () => {
    if (renderer.setRenderTarget === wrapped) renderer.setRenderTarget = original;
    installs -= 1;
    live = 0;
  };
}
