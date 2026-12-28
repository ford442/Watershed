/**
 * previewStore.ts — the live preview's switches and readout (#658 B): what the DOM half (the
 * preview bar, the timeline's trigger buttons) and the 3D half (PreviewStage, a lazy chunk) say
 * to each other. UI state only: no river, no undo step, and nothing here outlives the page.
 */
import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { HazardKind } from '../../systems/hazards/hazardTypes';

/** Sim seconds per second: paused, real time, or fast. */
export const PREVIEW_SPEEDS = [0, 1, 4] as const;
export type PreviewSpeed = (typeof PREVIEW_SPEEDS)[number];

/** The hazards the preview can set off: the two that are nothing but water. */
export const PREVIEW_TRIGGERS: ReadonlySet<string> = new Set<HazardKind>(['damRelease', 'flashFlood']);

export interface PreviewReadout {
  /** Preview clock, sim seconds. */
  clock: number;
  /** Mean water width over the selected segment, and its flood line's (m). */
  widthNow: number;
  widthPeak: number;
  /** Goes up with every river the water has been restarted on: an edit is on screen when it does. */
  revision: number;
  /** The hazard under way, if any. */
  hazard: { id: string; kind: HazardKind; phase: 'armed' | 'telegraph' | 'active'; secondsLeft: number | null } | null;
}

interface PreviewState {
  enabled: boolean;
  speed: PreviewSpeed;
  status: 'off' | 'starting' | 'live' | 'failed';
  readout: PreviewReadout | null;
  /** A hazard asked for and not yet handed to the session. */
  pendingTrigger: string | null;
  setEnabled: (enabled: boolean) => void;
  setSpeed: (speed: PreviewSpeed) => void;
  /** Set a hazard off in the preview; starts the preview and its clock when they are stopped. */
  trigger: (hazardId: string) => void;
}

export const previewStore = createStore<PreviewState>()((set, get) => ({
  enabled: true,
  speed: 1,
  status: 'off',
  readout: null,
  pendingTrigger: null,
  setEnabled: (enabled) => set({ enabled }),
  setSpeed: (speed) => set({ speed }),
  trigger: (pendingTrigger) => set({ pendingTrigger, enabled: true, speed: get().speed || 1 }),
}));

export function usePreview<T>(selector: (state: PreviewState) => T): T {
  return useStore(previewStore, selector);
}
