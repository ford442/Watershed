/**
 * sceneRendererSlot — the scene renderer, for the lazy debug readers (#620 A.2).
 *
 * FrameWorkTimer (entry) fills it; `rendererResources.ts` (the `?debug=1` F3
 * monitor and the harness's `__watershed.rendererResources`, both lazy) reads
 * it. Kept to the slot alone so the readers stay off the entry chunk.
 */
let renderer: object | null = null;

export function setSceneRenderer(next: object | null): void {
  renderer = next;
}

export function getSceneRenderer(): object | null {
  return renderer;
}
