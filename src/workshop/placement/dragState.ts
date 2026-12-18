/**
 * dragState.ts — whether the gizmo is mid-gesture (or just was).
 *
 * The viewport has click targets under the gizmo (the segment boundary planes).
 * A pointer-up that ends a drag also lands on them, and would re-select a
 * segment — which drops the placeable being held. Those targets ask `gizmoBusy`
 * and ignore the click. Module state, not zustand: nothing renders from it.
 */

/** A click this soon after a drag ended is the drag's own pointer-up. */
const SETTLE_MS = 250;

let dragging = false;
let endedAt = -Infinity;

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : 0);

export function setGizmoDragging(value: boolean): void {
  dragging = value;
  if (!value) endedAt = now();
}

export function gizmoBusy(): boolean {
  return dragging || now() - endedAt < SETTLE_MS;
}

/** Test seam. */
export function resetGizmoDragForTests(): void {
  dragging = false;
  endedAt = -Infinity;
}
