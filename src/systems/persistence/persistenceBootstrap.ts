/**
 * persistenceBootstrap.ts — Hydrates the session and run stores from PersistenceSystem on boot.
 *
 * Kept separate from PersistenceSystem to avoid circular imports with GameState.
 */

import { runGameStore, useGameStore } from '../GameState';
import { followRun } from '../session/RunStoreBridge';
import { useSessionStore } from '../session/sessionStore';
import {
  getRunBest,
  initPersistenceStore,
  loadPersistence,
  type PersistencePayload,
} from './PersistenceSystem';

// run-state: session — the page's settings persistence, wired once
let unsubscribeStore: (() => void) | null = null;
const PERSIST_DEBOUNCE_MS = 400;
// run-state: session — the debounced settings write
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePreferencePersist(mutator: (data: PersistencePayload) => void): void {
  const data = loadPersistence();
  mutator(data);
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    initPersistenceStore(data);
  }, PERSIST_DEBOUNCE_MS);
}

export function hydrateStoreForRun(runKey: string): void {
  const data = loadPersistence();
  const run = getRunBest(runKey);

  useSessionStore.setState({ settings: { ...data.settings }, ghostEnabled: data.ghostEnabled });
  useGameStore.setState({ vehicleType: data.vehicleType, highScore: run.bestScore });
}

export function initPersistence(runKey: string): void {
  hydrateStoreForRun(runKey);

  if (unsubscribeStore) return;

  const offSession = useSessionStore.subscribe((state, prev) => {
    const settingsChanged =
      state.settings.quality !== prev.settings.quality ||
      state.settings.soundVolume !== prev.settings.soundVolume;
    const ghostChanged = state.ghostEnabled !== prev.ghostEnabled;
    if (!settingsChanged && !ghostChanged) return;

    schedulePreferencePersist((data) => {
      if (settingsChanged) data.settings = { ...state.settings };
      if (ghostChanged) data.ghostEnabled = state.ghostEnabled;
    });
  });
  // The vehicle is the run's: follow the page's run, or a restart would leave this on the old store.
  const offRun = followRun((run) =>
    runGameStore(run).hook.subscribe((state, prev) => {
      if (state.vehicleType === prev.vehicleType) return;
      schedulePreferencePersist((data) => {
        data.vehicleType = state.vehicleType;
      });
    }),
  );
  unsubscribeStore = () => {
    offSession();
    offRun();
  };
}

/** Test helper — reset bootstrap subscriptions. */
export function resetPersistenceBootstrapForTests(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (unsubscribeStore) {
    unsubscribeStore();
    unsubscribeStore = null;
  }
}
