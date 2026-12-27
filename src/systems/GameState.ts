/**
 * GameState.ts — Global game state managed by Zustand
 *
 * RESPONSIBILITIES:
 * - Centralize player state (position, speed, biome, distance, segment)
 * - Pause / wipeout / respawn state
 * - Settings (graphics quality, sound volume)
 * - Provide frame-throttled batch updates to avoid excessive re-renders
 *
 * DESIGN:
 * - Uses Zustand for fine-grained subscriptions (components only re-render when
 *   the slices they select change).
 * - Player position is stored as a plain {x,y,z} object — NOT a THREE.Vector3 —
 *   so the store remains serializable and works with Zustand devtools.
 * - High-frequency updates (position every frame) are throttled in the caller
 *   (experience/InnerExperience.tsx) rather than inside the store.
 */

import { create } from 'zustand';
import { defineRunState } from '../sim/core/runScope';
import type { BiomeId } from '../configs/biomes';
import { DEFAULT_BIOME_ID } from '../configs/biomes';
import { RENDER_SCALE_MAX, clampRenderScale } from '../rendering/renderScale';
import type { WeatherBroadcast } from './weather/weatherBroadcast';
import type { LaunchLabelKey, TierLabelKey } from './score/scoreLaunch';
import type { VehicleKind } from '../vehicles/vehicleKind';

/** Combo flash catalog keys (#566: the store carries keys, the HUD translates). */
export type ComboLabelKey =
  | 'score.comboFlowState'
  | 'score.comboOnFire'
  | 'score.comboUnstoppable'
  | 'score.comboLegendary';

/** Reward / penalty popup catalog keys. */
export type RewardLabelKey =
  | TierLabelKey
  | 'score.cacheRetrieved'
  | 'score.uprightRun'
  | 'score.gearLost'
  | 'score.portageFailed'
  | 'score.floodSurvive'
  | 'score.floodSurviveMultiplier';

// =============================================================================
// TYPES
// =============================================================================

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

export interface GameSettings {
  quality: QualityPreset;
  soundVolume: number;
}

export interface SpawnPoint {
  x: number;
  y: number;
  z: number;
}

/**
 * The weather as the scene reads it (#503 C). The WeatherDirector is its one
 * writer (the SimCore `weather-director` system, weatherSimSystem.ts, when the
 * visual weather changes — about every 1% of a ramp); a run reset clears it. Subscribe to `weather.type` (it
 * changes rarely); read the rest with getState() where it is used per frame.
 */
export const CLEAR_WEATHER: WeatherBroadcast = { type: 'clear', intensity: 0, transition: 1, rippleStrength: 0 };

export interface GameState {
  playerPosition: { x: number; y: number; z: number };
  currentSpeed: number;
  currentBiome: BiomeId;
  isPaused: boolean;
  /** Whole metres downstream; written once per frame by useExperienceLifecycle. */
  distance: number;
  score: number;
  multiplier: number;
  topSpeed: number;
  /** The live combo flash's catalog key, or null. */
  comboLabelKey: ComboLabelKey | null;
  highScore: number;
  currentSegmentIndex: number;
  isWipeout: boolean;
  isJourneyComplete: boolean;
  isDodging: boolean;
  respawnSegmentIndex: number;
  waterfallGravityMultiplier: number;
  /** Spawn points indexed by segment id */
  spawnPoints: Record<number, SpawnPoint>;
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
  /** Sprint stamina for the runner (0.0–1.0). Single source of truth — never expose via vehicleRef. */
  sprintStamina: number;
  /** Active vehicle type — gates HUD elements and post-processing. */
  vehicleType: VehicleKind;
  /** Show best-run ghost replay during the current run. */
  ghostEnabled: boolean;
  /** Instant tier label popup at shelf launch (not the committed score). */
  launchPopup: { labelKey: LaunchLabelKey; id: number } | null;
  /** Last checkpoint split's delta vs the PB ghost (seconds; negative = ahead). `id` retriggers the HUD flash even when the value repeats. */
  lastSplitDelta: { deltaSeconds: number; id: number } | null;
  weather: WeatherBroadcast;
  /** Committed air-time reward after a valid landing. */
  latestReward: {
    tier: string;
    score: number;
    clean: boolean;
    id: number;
    /** Catalog key; null for a tier with no label. */
    labelKey: RewardLabelKey | null;
    /** The flood-survive multiplier shown in `score.floodSurviveMultiplier`. */
    labelMultiplier?: number;
  } | null;
}

export interface GameActions {
  setPlayerPosition: (pos: { x: number; y: number; z: number }) => void;
  setCurrentSpeed: (speed: number) => void;
  setCurrentBiome: (biome: BiomeId) => void;
  setIsPaused: (paused: boolean) => void;
  setDistance: (distance: number) => void;
  setScore: (score: number) => void;
  setMultiplier: (multiplier: number) => void;
  setTopSpeed: (topSpeed: number) => void;
  setComboLabelKey: (comboLabelKey: ComboLabelKey | null) => void;
  setHighScore: (highScore: number) => void;
  setCurrentSegmentIndex: (index: number) => void;
  setIsWipeout: (wipeout: boolean) => void;
  setJourneyComplete: () => void;
  /** Clear journey-complete overlay without a full run reset (seamless handoff). */
  clearJourneyComplete: () => void;
  setIsDodging: (dodging: boolean) => void;
  setRespawnSegmentIndex: (index: number) => void;
  setWaterfallGravityMultiplier: (multiplier: number) => void;
  setSpawnPoint: (segmentIndex: number, point: SpawnPoint) => void;
  /** Merge many spawn points in one store update (pool init / reset). */
  setSpawnPoints: (points: Record<number, SpawnPoint>) => void;
  setSettings: (settings: Partial<GameSettings>) => void;
  /** Clamps and quantizes to the valve's step before writing. Adaptive path only. */
  setRenderScale: (scale: number) => void;
  /** Clamps value to [0, 1] before writing. Call from useFrame via getState() — never via the hook. */
  setSprintStamina: (v: number) => void;
  setVehicleType: (type: VehicleKind) => void;
  setGhostEnabled: (enabled: boolean) => void;
  setLastSplitDelta: (delta: { deltaSeconds: number; id: number } | null) => void;
  setWeather: (weather: WeatherBroadcast) => void;
  resetGameState: () => void;
}

export type GameStore = GameState & GameActions;

// =============================================================================
// DEFAULTS
// =============================================================================

const DEFAULT_SETTINGS: GameSettings = {
  quality: 'medium',
  soundVolume: 0.8,
};

const INITIAL_STATE: GameState = {
  playerPosition: { x: 0, y: -6, z: -10 },
  currentSpeed: 0,
  currentBiome: DEFAULT_BIOME_ID,
  isPaused: false,
  distance: 0,
  score: 0,
  multiplier: 1,
  topSpeed: 0,
  comboLabelKey: null,
  highScore: 0,
  currentSegmentIndex: 0,
  isWipeout: false,
  isJourneyComplete: false,
  isDodging: false,
  respawnSegmentIndex: 0,
  waterfallGravityMultiplier: 1,
  spawnPoints: {},
  settings: { ...DEFAULT_SETTINGS },
  renderScale: RENDER_SCALE_MAX,
  sprintStamina: 1.0,
  vehicleType: 'runner',
  ghostEnabled: true,
  launchPopup: null,
  latestReward: null,
  lastSplitDelta: null,
  weather: CLEAR_WEATHER,
};

// =============================================================================
// STORE
// =============================================================================

const createGameStore = () => create<GameStore>((set) => ({
  ...INITIAL_STATE,

  setPlayerPosition: (pos) =>
    set((state) => ({
      playerPosition: { ...state.playerPosition, ...pos },
    })),

  setCurrentSpeed: (speed) => set({ currentSpeed: speed }),

  setCurrentBiome: (biome) => set({ currentBiome: biome }),

  setIsPaused: (paused) => set({ isPaused: paused }),

  // Same value → same state: zustand skips the notify, so a per-frame caller
  // costs no listener pass between whole-metre changes (#574 E.3).
  setDistance: (distance) => set((s) => (s.distance === distance ? s : { distance })),

  setScore: (score) => set({ score }),

  setMultiplier: (multiplier) => set({ multiplier }),

  setTopSpeed: (topSpeed) => set({ topSpeed }),

  setComboLabelKey: (comboLabelKey) => set({ comboLabelKey }),

  setHighScore: (highScore) => set({ highScore }),

  setCurrentSegmentIndex: (index) => set({ currentSegmentIndex: index }),

  setIsWipeout: (wipeout) => set({ isWipeout: wipeout }),

  setJourneyComplete: () =>
    set((state) => {
      const finalScore = state.score;
      const newHighScore = Math.max(state.highScore, finalScore);
      return {
        isJourneyComplete: true,
        isPaused: true,
        highScore: newHighScore,
      };
    }),

  clearJourneyComplete: () =>
    set({
      isJourneyComplete: false,
      isPaused: false,
    }),

  setIsDodging: (dodging) => set({ isDodging: dodging }),

  setRespawnSegmentIndex: (index) => set({ respawnSegmentIndex: index }),

  setWaterfallGravityMultiplier: (multiplier) =>
    set({ waterfallGravityMultiplier: multiplier }),

  setSpawnPoint: (segmentIndex, point) =>
    set((state) => {
      const prev = state.spawnPoints[segmentIndex];
      if (
        prev &&
        prev.x === point.x &&
        prev.y === point.y &&
        prev.z === point.z
      ) {
        return state;
      }
      return {
        spawnPoints: { ...state.spawnPoints, [segmentIndex]: point },
      };
    }),

  setSpawnPoints: (points) =>
    set((state) => {
      let changed = false;
      const next = { ...state.spawnPoints };
      for (const key of Object.keys(points)) {
        const segmentIndex = Number(key);
        const point = points[segmentIndex];
        const prev = next[segmentIndex];
        if (
          !prev ||
          prev.x !== point.x ||
          prev.y !== point.y ||
          prev.z !== point.z
        ) {
          next[segmentIndex] = point;
          changed = true;
        }
      }
      return changed ? { spawnPoints: next } : state;
    }),

  setSettings: (partial) =>
    set((state) => ({
      settings: { ...state.settings, ...partial },
    })),

  setRenderScale: (scale) => set({ renderScale: clampRenderScale(scale) }),

  setSprintStamina: (v) => set({ sprintStamina: Math.min(1, Math.max(0, v)) }),

  setVehicleType: (type) => set({ vehicleType: type }),

  setGhostEnabled: (enabled) => set({ ghostEnabled: enabled }),

  setLastSplitDelta: (delta) => set({ lastSplitDelta: delta }),

  setWeather: (weather) => set({ weather }),

  resetGameState: () =>
    set((state) => ({
      ...INITIAL_STATE,
      highScore: state.highScore,
      settings: { ...state.settings },
      // The valve describes the machine, not the run. Resetting it on every
      // respawn would make the player re-earn the same measurement, and a
      // wipeout would briefly restore the resolution that was dropping frames.
      renderScale: state.renderScale,
      vehicleType: state.vehicleType,
      ghostEnabled: state.ghostEnabled,
    })),
}));

type GameStoreHook = ReturnType<typeof createGameStore>;

/**
 * Each run's store (#593 C.3): the run state the HUD renders and the hosts
 * write lives with the run, so two runs in one process never share a segment,
 * a wipeout latch or a timer. The page holds one run, so the page holds one
 * store, as before. `frameCount` is `batchFrameUpdate`'s throttle.
 */
export const runGameStore = defineRunState('game-store', () => ({ hook: createGameStore(), frameCount: 0 }));

function useActiveGameStore<U>(selector?: (state: GameStore) => U): U {
  return runGameStore().hook(selector as (state: GameStore) => U);
}

/**
 * The active run's store, by its old name: the hook, `getState`, `setState`
 * and `subscribe` resolve the active run at the call (the browser's on the page).
 */
// run-state: session — a stateless facade: every call resolves the active run's store
export const useGameStore = Object.assign(useActiveGameStore, {
  getState: () => runGameStore().hook.getState(),
  getInitialState: () => runGameStore().hook.getInitialState(),
  setState: ((...args: Parameters<GameStoreHook['setState']>) => runGameStore().hook.setState(...args)) as GameStoreHook['setState'],
  subscribe: (listener: Parameters<GameStoreHook['subscribe']>[0]) => runGameStore().hook.subscribe(listener),
}) as GameStoreHook;

// =============================================================================
// SELECTOR HOOKS (convenience)
// =============================================================================

/** Subscribe only to biome — useful for biome badge */
export function usePlayerBiome() {
  return useGameStore((s) => s.currentBiome);
}

/** Subscribe only to quality preset */
export function useQualityPreset(): QualityPreset {
  return useGameStore((s) => s.settings.quality);
}

export function getQualityPresetNow(): QualityPreset {
  return useGameStore.getState().settings.quality;
}

/** Subscribe only to the adaptive render scale (#419 phase C). */
export function useRenderScale(): number {
  return useGameStore((s) => s.renderScale);
}

// =============================================================================
// THROTTLED BATCH UPDATE (for useFrame callers)
// =============================================================================

const POSITION_UPDATE_INTERVAL = 3; // Update Zustand every 3rd frame

/**
 * Throttled frame update — call this inside `useFrame` to push physics state
 * into the store without hammering React on every frame.
 *
 * PERF: Only dispatches to Zustand every N frames. Physics-critical code
 * should read the rigid body ref directly, not the store.
 */
export function batchFrameUpdate(
  pos: { x: number; y: number; z: number },
  speed: number,
  segmentIndex: number
): void {
  const run = runGameStore();
  run.frameCount += 1;

  if (run.frameCount % POSITION_UPDATE_INTERVAL === 0) {
    useGameStore.setState({
      playerPosition: pos,
      currentSpeed: speed,
      currentSegmentIndex: segmentIndex,
    });
  } else {
    // currentSpeed changes every frame: only HUD leaves may subscribe to it.
    // Scene-root hooks read it with getState() inside useFrame (#503 B).
    useGameStore.setState({
      currentSpeed: speed,
      currentSegmentIndex: segmentIndex,
    });
  }
}
