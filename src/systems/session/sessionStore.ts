/**
 * sessionStore.ts — the player's side of what used to be one game store (#658 A).
 *
 * One per page, outside every run: the graphics preset and volume the boot
 * negotiated, the adaptive render scale the machine earned, and whether the
 * best-run ghost is shown. A restart replaces the run (`GameState.ts`, a
 * `defineRunState` slot) and leaves this alone, so nothing has to be carried
 * across by hand; a second run in the page (the Workshop's preview) cannot
 * write it by stepping.
 *
 * A run that must not follow the player's preset (a headless campaign run)
 * pins its own with `pinRunQuality`; `getQualityPresetNow` reads that first.
 */
import { create } from 'zustand';
import { RENDER_SCALE_MAX, clampRenderScale } from '../../rendering/renderScale';
import { defineRunState } from '../../sim/core/runScope';

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

export interface GameSettings {
  quality: QualityPreset;
  soundVolume: number;
}

export interface SessionStore {
  settings: GameSettings;
  /**
   * Adaptive render scale — a 0.5–1.0 multiplier on the quality preset's DPR
   * ceiling (#419 phase C).
   *
   * Runtime state, not a setting: the player never picks it, `LODManager`
   * derives it from measured frame time, and it is deliberately not persisted —
   * a rough patch on one session should not follow the player onto a machine,
   * a driver, or a map that no longer needs it.
   */
  renderScale: number;
  /** Show best-run ghost replay during the current run. */
  ghostEnabled: boolean;
  setSettings: (settings: Partial<GameSettings>) => void;
  /** Clamps and quantizes to the valve's step before writing. Adaptive path only. */
  setRenderScale: (scale: number) => void;
  setGhostEnabled: (enabled: boolean) => void;
}

// run-state: session — the player's settings mirror and the machine's render scale, outliving every run
export const useSessionStore = create<SessionStore>((set) => ({
  settings: { quality: 'medium', soundVolume: 0.8 },
  renderScale: RENDER_SCALE_MAX,
  ghostEnabled: true,
  setSettings: (partial) => set((state) => ({ settings: { ...state.settings, ...partial } })),
  setRenderScale: (scale) => set({ renderScale: clampRenderScale(scale) }),
  setGhostEnabled: (enabled) => set({ ghostEnabled: enabled }),
}));

const runQuality = defineRunState('run-quality', () => ({ pinned: null as QualityPreset | null }));

/** Pin the active run's preset, apart from the player's (a headless run); null releases it. */
export function pinRunQuality(preset: QualityPreset | null): void {
  runQuality().pinned = preset;
}

/** Subscribe only to the quality preset. */
export function useQualityPreset(): QualityPreset {
  return useSessionStore((s) => s.settings.quality);
}

/** The preset the active run plays at: its own pin, else the player's. */
export function getQualityPresetNow(): QualityPreset {
  return runQuality().pinned ?? useSessionStore.getState().settings.quality;
}

/** Subscribe only to the adaptive render scale (#419 phase C). */
export function useRenderScale(): number {
  return useSessionStore((s) => s.renderScale);
}
