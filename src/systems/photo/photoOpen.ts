/**
 * photoOpen.ts — whether Photo mode is open (E.1), and nothing else.
 *
 * The scene root and the HUD need this one bit on the boot path; everything else about Photo mode
 * (`photoState`, the panel, the stage) is a lazy chunk. Written by `photoState.begin / end`.
 */
import { useSyncExternalStore } from 'react';

// run-state: session — the page's photo mode is open or it is not
let open = false;
// run-state: session — the components hearing about it
const listeners = new Set<() => void>();

export function setPhotoOpen(next: boolean): void {
  if (open === next) return;
  open = next;
  for (const fn of [...listeners]) fn();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export function usePhotoOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open, () => false);
}
