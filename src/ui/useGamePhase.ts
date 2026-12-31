/**
 * useGamePhase.ts — menu → playing → paused, and everything that moves the
 * game between them, split out of App (#521 C1).
 *
 * Owns the phase, the deferred world mount, the Options panel, the selected map
 * and launch hour, the run-start path (`handleStart`), the one PAUSE consumer,
 * pointer-lock pause/resume, and Enter-to-start. `MenuShell` renders the
 * overlays from what this returns.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DebugStageController } from '../debug/debugStages';
import { initPersistence, hydrateStoreForRun } from '../systems/persistence/persistenceBootstrap';
import { getActiveRunKey, setProceduralSeedOverride, setVehicleChoice } from '../utils/runContext';
import { useGameStore } from '../systems/GameState';
import { MAP_REGISTRY, type MapRegistryId } from '../maps/registry';
import { setActiveUserRiver, type UserRiver } from '../systems/map/userRiverSession';
import { syncMapUrl } from '../maps/campaign';
import { setLastMapId, getLaunchHour } from '../systems/persistence/PersistenceSystem';
import { initRunSession } from '../systems/journey/runSession';
import type { RunConditions } from '../systems/journey/runSessionTypes';
import { resolveInitialVehicle } from '../experience/hooks/useInnerExperience';
import { VEHICLE_CHUNKS } from '../vehicles/vehicleChunks';
import { rehydrateSettings } from '../systems/settings/useSettingsStore';
import { isScriptedInputMode } from '../input/scriptedRun';
import { expeditionRuntime } from '../systems/expedition/expeditionSimSystem';
import { beginPageExpedition, bootMap, isExpeditionRun } from './expedition/startExpedition';
import { LEAGUE_URL } from '../config/league';
import { isClockedRun, isRaceRun, setRunClock, type RunClockOwner } from '../input/fixedClock';
import { runStageFor } from '../experience/runClock/runStages';
import { raceRoom } from '../race/raceRoomChunk';
import { onPauseRequest } from '../input/pauseBus';
import { useInputStore } from '../input/InputHub';
import { isTouchInputMode } from '../input/touchMode';
import { stopHaptics } from '../input/haptics';
import { currentHash, queryFlags } from '../config/queryFlags';
import { restartBrowserRun } from '../sim/core/browserRestart';
import type { LevelData } from '../systems/map/MapSystem.types';
import type { VehicleKind } from '../vehicles/vehicleKind';

/** Game phase determines which overlays are visible */
export type GamePhase = 'menu' | 'playing' | 'paused';

export interface StartOptions {
  launchHour?: number | undefined;
  placedCacheIds?: string[];
  loadoutId?: string;
  journeyMode?: 'single' | 'journey';
  conditions?: Partial<RunConditions> | undefined;
  vehicle?: VehicleKind | null;
  userRiver?: UserRiver;
  /** Run it for the league (#660 C): on the run clock, so it can be verified. */
  league?: boolean;
  /** Run it against a friend (#671): on the run clock too, held to the seed the two agreed on. */
  race?: { seed: number };
  /** The river of an expedition (#684); the map is `expedition`. */
  expedition?: { seed: number };
}

export type StartRun = (mapId?: MapRegistryId, options?: StartOptions) => void;

/** The River Workshop over the menu: closed, or open (optionally on a river to load). */
export interface WorkshopPhase {
  open: boolean;
  /** A river to open in it (a shared link); null keeps the Workshop's own draft. */
  seed: LevelData | null;
}

/** A scripted run or the benchmark: nobody holds the pointer or pauses. */
const isUnattended = (): boolean => isScriptedInputMode() || queryFlags().bench;

const isTypingTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  const role = el.getAttribute('role');
  return (
    el.isContentEditable ||
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    role === 'textbox' ||
    role === 'searchbox'
  );
};

/** What this start is for, when it is a clocked run (input/fixedClock.ts). */
const clockedOwner = (options: StartOptions | undefined): RunClockOwner | null =>
  options?.race ? 'race' : LEAGUE_URL !== '' && options?.league ? 'league' : null;

/** A page opened from a race link: an invite to answer, or an answer to hand back (src/race/raceLink.ts). */
const hasRaceLink = (): boolean => currentHash().includes('race=');

export function useGamePhase(debug: DebugStageController, bootReady: boolean) {
  const [phase, setPhase] = useState<GamePhase>('menu');
  /** Heavy Physics/track mount — deferred after Start so the menu can unmount first. */
  const [worldEnabled, setWorldEnabled] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The Journey screen (#611) over the start menu. */
  const [journeyOpen, setJourneyOpen] = useState(false);
  /** The History screen (#578) over the start menu. */
  const [historyOpen, setHistoryOpen] = useState(false);
  /** The Expedition panel (#684) over the start menu. */
  const [expeditionOpen, setExpeditionOpen] = useState(false);
  const [leagueOpen, setLeagueOpen] = useState(false);
  /** The race room (#671): the lobby over the menu, and over the run until the player leaves it. */
  const [raceOpen, setRaceOpen] = useState(false);
  /** Its chunk did not load (it is not precached): the start menu says so. */
  const [raceFailed, setRaceFailed] = useState(false);
  /** Bumps each restart; Experience / SettingsSync remount under it, on the new run (A.1). */
  const [runEpoch, setRunEpoch] = useState(0);
  const [restartPending, setRestartPending] = useState(false);
  const lastStartRef = useRef<{ mapId: MapRegistryId; options?: StartOptions | undefined } | null>(null);
  /** Photo mode (E.1) over the paused run. */
  const [photoOpen, setPhotoOpen] = useState(false);
  const settingsOpenRef = useRef(settingsOpen);
  useEffect(() => {
    settingsOpenRef.current = settingsOpen;
  }, [settingsOpen]);
  // The map the page booted on, read once; the pick below starts there and moves.
  const [bootMapId] = useState<MapRegistryId>(bootMap);
  const [selectedMapId, setSelectedMapId] = useState<MapRegistryId>(bootMapId);
  /** The last pick from the map list: what the menu returns to after a map that is not on it. */
  const listedMapRef = useRef<MapRegistryId>(MAP_REGISTRY[bootMapId].menuHidden ? 'meander' : bootMapId);
  // The boats are their own chunks: a map that starts on one fetches it while the menu is up.
  useEffect(() => {
    VEHICLE_CHUNKS[resolveInitialVehicle(selectedMapId)]?.preload();
  }, [selectedMapId]);
  const [activeLaunchHour, setActiveLaunchHour] = useState(() => getLaunchHour());
  // The River Workshop (src/workshop/, lazy): `?editor=1` opens it at boot.
  const [workshop, setWorkshop] = useState<WorkshopPhase>(() => ({ open: queryFlags().editor, seed: null }));
  /** True while a Workshop Test run plays: quitting it goes back to the Workshop. */
  const returnToWorkshopRef = useRef(false);

  useEffect(() => {
    // Once, for the boot map. A later pick re-syncs the URL itself (onMapSelect).
    initPersistence(getActiveRunKey(bootMapId, resolveInitialVehicle(bootMapId)));
    syncMapUrl(bootMapId);
  }, [bootMapId]);

  // Client-only rehydration of persisted settings (skipHydration in the store).
  // Flips `_hasHydrated`, which gates the panel + all setting application.
  useEffect(() => {
    rehydrateSettings();
  }, []);

  // Handheld envelope (#486 C): viewport + HUD scale as CSS variables, touch-action: none.
  const touchMode = isTouchInputMode();
  useEffect(() => {
    if (!touchMode) return undefined;
    let dispose: (() => void) | null = null;
    let cancelled = false;
    void import('../input/handheld').then((m) => {
      if (!cancelled) dispose = m.applyHandheldEnvelope();
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [touchMode]);

  // Menu pick and the in-run map change (Experience's onMapChange) alike.
  const handleSelectMap = useCallback((mapId: MapRegistryId) => {
    setSelectedMapId(mapId);
    syncMapUrl(mapId);
    // A map off the list (First Descent) is visited, not picked: it is not "last played".
    if (!MAP_REGISTRY[mapId].menuHidden) {
      listedMapRef.current = mapId;
      setLastMapId(mapId);
    }
    hydrateStoreForRun(getActiveRunKey(mapId, resolveInitialVehicle(mapId)));
  }, []);

  useEffect(() => {
    useGameStore.getState().setIsPaused(phase === 'paused' || phase === 'menu');
  }, [phase]);

  // The one PAUSE consumer (#486 B). A gamepad's Start and the touch Pause button
  // arrive as the hub's PAUSE bit; Escape pauses a player who is not holding
  // pointer lock (with lock, the browser eats Escape and `pointerlockchange`
  // below does the pausing). Resume is each menu's own job.
  useEffect(() => {
    const pause = () => {
      if (isUnattended()) return;
      if (document.pointerLockElement) document.exitPointerLock();
      stopHaptics();
      setPhase((prev) => (prev === 'playing' ? 'paused' : prev));
    };
    const offBus = onPauseRequest(pause);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && !e.repeat && !document.pointerLockElement) pause();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      offBus();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Detect pointer lock loss as pause trigger
  const { isStageEnabled, setStageFailure, setStageLoading, setStageSuccess } = debug;
  useEffect(() => {
    if (!isStageEnabled('uiOverlay')) return;
    setStageLoading('uiOverlay');
    try {
      const handlePointerLockChange = () => {
        try {
          const locked = !!document.pointerLockElement;
          setPhase((prev) => {
            // Don't auto-resume while the Options panel is open — the player
            // must dismiss settings and click RESUME (user gesture) to re-lock.
            if (locked && prev === 'paused' && !settingsOpenRef.current) return 'playing';
            // A scripted run (?input=script:) never holds pointer lock — #486 A.
            // Neither does a touch player: their unlock is not a pause (#486 C).
            if (
              !locked &&
              prev === 'playing' &&
              !isUnattended() &&
              useInputStore.getState().activeSourceId !== 'touch'
            ) {
              return 'paused';
            }
            return prev;
          });
        } catch (error) {
          setStageFailure('uiOverlay', error);
        }
      };

      document.addEventListener('pointerlockchange', handlePointerLockChange);
      setStageSuccess('uiOverlay');
      return () => document.removeEventListener('pointerlockchange', handlePointerLockChange);
    } catch (error) {
      setStageFailure('uiOverlay', error);
    }
  }, [isStageEnabled, setStageFailure, setStageLoading, setStageSuccess]);

  const requestPointerLockSafely = useCallback(() => {
    // Touch has no pointer to lock (iOS has no Pointer Lock at all): the start
    // button works on a plain tap.
    if (queryFlags().noPointerLock || isUnattended() || isTouchInputMode()) return;
    // Canvas may already be locked (e.g. PointerLockControls' own lockOnClick
    // handler beat us to it), or detached/swapped (renderer preference change
    // remounts the Canvas with a new key). Guard both to avoid the
    // WrongDocumentError/unhandled rejection that requestPointerLock throws
    // for a stale or already-locked element.
    if (document.pointerLockElement) return;
    const canvas = document.querySelector('canvas');
    if (!canvas || !canvas.isConnected) return;
    try {
      canvas.requestPointerLock()?.catch((err: unknown) => {
        console.warn('[App] Pointer lock failed:', err);
      });
    } catch (err) {
      console.warn('[App] Pointer lock failed:', err);
    }
  }, []);

  /** Start on the page's current run, whatever it was started as: `handleStart` and the restart decide that. */
  const beginRun = useCallback<StartRun>(
    (mapId = selectedMapId, options) => {
      // Before the run key is read: a player's river keys its own bests.
      setActiveUserRiver(options?.userRiver ?? null);
      // Absent (Enter, Daily River, replay) keeps the menu's pick for this map.
      if (options?.vehicle !== undefined) setVehicleChoice(mapId, options.vehicle);
      if (options?.race) setProceduralSeedOverride(options.race.seed);
      // Its river is drawn here, before anything reads the map; the seed has its own day.
      const day = mapId === 'expedition' ? beginPageExpedition(options?.expedition?.seed) : options;
      handleSelectMap(mapId);
      initRunSession({
        mapId,
        launchHour: day?.launchHour,
        conditions: day?.conditions,
        placedCacheIds: options?.placedCacheIds,
        loadoutId: options?.loadoutId,
        journeyMode: options?.journeyMode ?? 'single',
      });
      // The run key depends on the new session (a Daily River keys by date),
      // so the store's bests hydrate again now that it exists.
      hydrateStoreForRun(getActiveRunKey(mapId, resolveInitialVehicle(mapId)));
      setActiveLaunchHour(day?.launchHour ?? getLaunchHour());
      setPhase('playing');
      setExpeditionOpen(false);
      if (isTouchInputMode()) void import('../input/handheld').then((m) => m.tryLockLandscape());
      // Defer world mount by two frames so StartMenu can unmount and paint
      // before Rapier + 7 track segments block the main thread.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setWorldEnabled(true);
        });
      });
      requestPointerLockSafely();
    },
    [handleSelectMap, requestPointerLockSafely, selectedMapId],
  );

  const handleStart = useCallback<StartRun>(
    (mapId = selectedMapId, options) => {
      lastStartRef.current = { mapId, options };
      const fresh = clockedOwner(options) || isClockedRun() || mapId === 'expedition' || isExpeditionRun();
      if (!fresh) {
        beginRun(mapId, options);
        return;
      }
      // A clocked run and an expedition start from a page run nothing has touched, and the run after
      // one starts clear of it: they go through the restart. The pointer lock needs this click, so
      // it is asked for now.
      requestPointerLockSafely();
      if (mapId !== 'expedition') setRestartPending(true);
      // The menu's panel has the runtime in; a page opened on `?map=expedition` may not yet.
      else {
        expeditionRuntime.load().then(
          () => setRestartPending(true),
          (error: unknown) => console.warn('[App] the expedition chunk failed to load', error),
        );
      }
    },
    [beginRun, requestPointerLockSafely, selectedMapId],
  );

  const handleResume = useCallback(() => {
    setPhotoOpen(false);
    setPhase('playing');
    requestPointerLockSafely();
  }, [requestPointerLockSafely]);

  useEffect(() => {
    if (!restartPending || worldEnabled) return undefined;
    // After the world's unmount has painted: nothing still holds the old run's slots.
    const frame = requestAnimationFrame(() => {
      const last = lastStartRef.current;
      // Before anything of the new run mounts: its water, tiles and frame loop go by it. A clock
      // whose chunk never loaded leaves an ordinary run, not a held one.
      const owner = clockedOwner(last?.options);
      if (owner && runStageFor(owner)) setRunClock('holding', owner);
      else setRunClock('off');
      restartBrowserRun();
      setRunEpoch((n) => n + 1);
      setRestartPending(false);
      if (last) beginRun(last.mapId, last.options);
    });
    return () => cancelAnimationFrame(frame);
  }, [beginRun, restartPending, worldEnabled]);

  const backToMenu = useCallback(() => {
    setPhotoOpen(false);
    setWorldEnabled(false);
    setPhase('menu');
    if (MAP_REGISTRY[selectedMapId].menuHidden) handleSelectMap(listedMapRef.current);
    if (returnToWorkshopRef.current) {
      returnToWorkshopRef.current = false;
      setActiveUserRiver(null);
      setWorkshop({ open: true, seed: null });
    }
  }, [handleSelectMap, selectedMapId]);

  /** Restart: unmount the world, drop the run, make a fresh one and start the same run again. */
  const handleRestart = useCallback(() => {
    if (!lastStartRef.current) return;
    if (document.pointerLockElement) document.exitPointerLock();
    // A race is two players' run: another one is agreed in the room, which is still open.
    if (isRaceRun()) {
      backToMenu();
      return;
    }
    stopHaptics();
    setPhotoOpen(false);
    setWorldEnabled(false);
    setRestartPending(true);
  }, [backToMenu]);

  const handleQuit = backToMenu;

  /** From an expedition's results: another river, everything else as it was. */
  const handleNewExpedition = useCallback(
    (seed: number) => {
      lastStartRef.current = { mapId: 'expedition', options: { ...lastStartRef.current?.options, expedition: { seed } } };
      handleRestart();
    },
    [handleRestart],
  );

  /** The room outlives the runs raced from it; it is loaded first, so a device that cannot fetch it stays on the menu. */
  const openRace = useCallback(() => {
    setRaceFailed(false);
    raceRoom.load().then(
      () => setRaceOpen(true),
      () => setRaceFailed(true),
    );
  }, []);
  const closeRace = useCallback(() => setRaceOpen(false), []);
  useEffect(() => {
    const onHash = () => {
      if (hasRaceLink()) openRace();
    };
    onHash();
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [openRace]);

  const handleReturnToMenu = useCallback(() => {
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    backToMenu();
  }, [backToMenu]);

  const openWorkshop = useCallback((seed: LevelData | null = null) => {
    setSettingsOpen(false);
    setWorkshop({ open: true, seed });
  }, []);

  const closeWorkshop = useCallback(() => {
    setWorkshop({ open: false, seed: null });
  }, []);

  /** Workshop "Test run": play the draft as a player river, then come back. */
  const startTestRun = useCallback(
    (userRiver: UserRiver) => {
      returnToWorkshopRef.current = true;
      setWorkshop({ open: false, seed: null });
      handleStart(selectedMapId, { journeyMode: 'single', userRiver });
    },
    [handleStart, selectedMapId],
  );

  // Enter starts from the menu with the selected map.
  useEffect(() => {
    if (phase !== 'menu' || workshop.open || journeyOpen || historyOpen || expeditionOpen || leagueOpen || raceOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.key === 'Enter') {
        if (!bootReady) return;
        e.preventDefault();
        handleStart(selectedMapId, { launchHour: undefined, placedCacheIds: [] });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bootReady, expeditionOpen, handleStart, historyOpen, journeyOpen, leagueOpen, phase, raceOpen, selectedMapId, workshop.open]);

  return {
    phase,
    worldEnabled,
    settingsOpen,
    setSettingsOpen,
    photoOpen,
    setPhotoOpen,
    journeyOpen,
    setJourneyOpen,
    historyOpen,
    setHistoryOpen,
    expeditionOpen,
    setExpeditionOpen,
    leagueOpen,
    setLeagueOpen,
    raceOpen,
    raceFailed,
    openRace,
    closeRace,
    selectedMapId,
    activeLaunchHour,
    handleSelectMap,
    handleStart,
    handleResume,
    handleRestart,
    handleNewExpedition,
    runEpoch,
    handleQuit,
    handleReturnToMenu,
    workshop,
    openWorkshop,
    closeWorkshop,
    startTestRun,
  };
}

export type GamePhaseState = ReturnType<typeof useGamePhase>;
