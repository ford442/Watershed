/**
 * placementKeys.ts — the gizmo's keyboard (River Workshop, #611 / #597 D.3):
 * everything the 3D handles do, from the keys, so the viewport is not a mouse-
 * only surface.
 *
 *   G / R / S          move / rotate / scale mode
 *   arrow keys         nudge the selected item (Shift: coarse)
 *   Delete / Backspace remove it (never the spawn)
 *   Escape             let go
 *
 * Mounted on the viewport wrapper, so it only hears keys while the viewport or
 * the placement bar has focus; typing in an inspector field never reaches it,
 * and Ctrl / Cmd / Alt chords (undo, the timeline's Alt+Arrow reorder) pass
 * through. A burst of nudges on one item is one undo step: the coalesce key
 * holds until key-up or blur ends the gesture.
 */

import type React from 'react';
import { readPose } from './placeables';
import { nudgeInput, type NudgeMode } from './placementEdits';
import { workshopStore, type GizmoMode } from '../workshopStore';

const MODE_KEYS: Readonly<Record<string, GizmoMode>> = { g: 'translate', r: 'rotate', s: 'scale' };

const ARROWS: Readonly<Record<string, { x: -1 | 0 | 1; z: -1 | 0 | 1 }>> = {
  ArrowLeft: { x: -1, z: 0 },
  ArrowRight: { x: 1, z: 0 },
  ArrowUp: { x: 0, z: 1 },
  ArrowDown: { x: 0, z: -1 },
};

function typingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

/** `onKeyDown` for the viewport wrapper. */
export function onPlacementKeyDown(e: React.KeyboardEvent): void {
  if (e.ctrlKey || e.metaKey || e.altKey || typingTarget(e.target)) return;
  const store = workshopStore.getState();
  if (!store.level) return;

  const mode = MODE_KEYS[e.key.toLowerCase()];
  if (mode) {
    e.preventDefault();
    e.stopPropagation();
    store.setGizmoMode(mode);
    return;
  }

  const selected = store.selectedPlaceable;
  if (e.key === 'Escape' && selected) {
    e.preventDefault();
    e.stopPropagation();
    store.selectPlaceable(null);
    return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
    e.preventDefault();
    e.stopPropagation();
    store.deleteSelectedPlaceable();
    return;
  }

  const arrow = ARROWS[e.key];
  if (!arrow || !selected) return;
  e.preventDefault();
  e.stopPropagation();
  const pose = readPose(store.level, selected);
  if (!pose) return;
  const nudgeMode: NudgeMode = store.gizmoMode;
  // Rotating and scaling have one axis: the vertical arrows speak for it.
  const x = nudgeMode === 'translate' ? arrow.x : ((arrow.x || arrow.z) as -1 | 1);
  const input = nudgeInput(store.level, pose, nudgeMode, { x, z: nudgeMode === 'translate' ? arrow.z : 0, coarse: e.shiftKey });
  if (!input) return;
  store.placePlaceable(selected, input, { coalesce: `nudge:${JSON.stringify(selected)}:${nudgeMode}` });
}

/** Releasing an arrow ends the burst: the next nudge is a new undo step. */
export function onPlacementKeyUp(e: React.KeyboardEvent): void {
  if (e.key in ARROWS) workshopStore.getState().endGesture();
}
