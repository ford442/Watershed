import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type { FlowForecastSample } from '../../components/FlowForecast';
import { PLAYER_SPAWN } from '../../constants/game';
import { useBiomeSetters } from '../../systems/biome/BiomeSystem';
import { normalizeBiomeId, type BiomeId } from '../../configs/biomes';
import { getLiveChunkManager } from '../../systems/map/ChunkManager';
import { respawnPoint } from '../../systems/map/respawnPoint';
import { commitJourneyScore, resetScoreSystemState } from '../../systems/score/ScoreSystem';
import { isFixedClockRun } from '../../input/fixedClock';
import { flushErosion, setErosionStore } from '../../systems/water/erosionField';
import { useGameStore } from '../../systems/GameState';
import { performSeamlessMapHandoff } from './seamlessMapHandoff';
import { buildDefaultForecastSamples, authoredBiomeTransitionSeconds, forecastSamplesEqual, resolveInitialMapId } from './experienceWorldHelpers';
import { resetRunSession } from '../../utils/resetRunSession';
import type { TrackManagerRef } from '../../components/TrackManager';
import type { MapRegistryId } from '../../maps/registry';
import { getJourneyCompletionDecision, syncMapUrl } from '../../maps/campaign';
import { useStageActions, type DebugStageController } from '../../debug/debugStages';
import { DEFAULT_MAPS } from '../constants';
import type { VehicleRigidBodyRef } from '../types';
import {
  getGhostBestScoreForMap,
  markMapCompleted,
  setLastMapId,
} from '../../systems/persistence/PersistenceSystem';
import { hydrateStoreForRun } from '../../systems/persistence/persistenceBootstrap';
import { getActiveRunKey } from '../../utils/runContext';
import {
  initRunSession,
  getActiveLaunchHour,
  getRunMap,
  getRunSession,
  isJourneyMode,
} from '../../systems/journey/runSession';
import { getLaunchHour, loadErosionPlane, saveErosionPlane } from '../../systems/persistence/PersistenceSystem';
import { getExpeditionView } from '../../systems/expedition/expeditionRun';
import { getActiveUserRiver, subscribeUserRiver, userRiverMapDefinition } from '../../systems/map/userRiverSession';
import { queryParams } from '../../config/queryFlags';
import { useScreenshotApi } from '../../harness/useScreenshotApi';
import { useLessonHost } from './useLessonHost';

interface UseExperienceWorldOptions {
  debug: DebugStageController;
  vehicleRef: RefObject<VehicleRigidBodyRef | null>;
  trackManagerRef: RefObject<TrackManagerRef | null>;
  /** Controlled map id from App / StartMenu (URL parity). */
  mapId?: MapRegistryId | undefined;
  onMapChange?: ((mapId: MapRegistryId) => void) | undefined;
  onReturnToMenu?: (() => void) | undefined;
  launchHour?: number | undefined;
}

/**
 * The biome a run of the map starts in: the map's `initialBiome`, unless the
 * treadmill's pool is already up, which has reported its spawn segment's biome
 * (ChunkManager.seedSpawnBiome; the meander opens in a glacier prelude, cold
 * from frame 1). The pool waits for the rock material, so it lands before or
 * after the deferred start-state sync below depending on load: the sync must
 * keep what the pool reported, or frame 0 (and every replay of the run) would
 * depend on which came first.
 */
function runStartBiome(initialBiome: BiomeId): BiomeId {
  const pool = getLiveChunkManager();
  return pool ? normalizeBiomeId(pool.getCurrentBiome()) : initialBiome;
}

export function useExperienceWorld({
  debug: controller,
  vehicleRef,
  trackManagerRef,
  mapId: controlledMapId,
  onMapChange,
  onReturnToMenu,
  launchHour: controlledLaunchHour,
}: UseExperienceWorldOptions) {
  const debug = useStageActions(controller);
  const launchHour = controlledLaunchHour ?? getActiveLaunchHour() ?? getLaunchHour();
  const { setBiome: setBiomeContext, snapBiome: snapBiomeContext } = useBiomeSetters();

  const currentSegmentIndex = useGameStore((s) => s.currentSegmentIndex);
  const isJourneyComplete = useGameStore((s) => s.isJourneyComplete);
  const setIsWipeout = useGameStore((s) => s.setIsWipeout);
  const setCurrentSegmentIndex = useGameStore((s) => s.setCurrentSegmentIndex);
  const setRespawnSegmentIndex = useGameStore((s) => s.setRespawnSegmentIndex);
  const setWaterfallGravityMultiplier = useGameStore((s) => s.setWaterfallGravityMultiplier);
  const spawnPoints = useGameStore((s) => s.spawnPoints);
  const respawnSegmentIndex = useGameStore((s) => s.respawnSegmentIndex);

  const [levelUrl, setLevelUrl] = useState<string | null>(null);
  const [levelLoadError, setLevelLoadError] = useState<Error | string | null>(null);
  const [isLoadingLevel, setIsLoadingLevel] = useState(false);
  const [loadedLevelState, setLoadedLevelState] = useState<unknown>(null);
  const [forecastSamples, setForecastSamples] = useState<FlowForecastSample[]>(
    () => buildDefaultForecastSamples(launchHour),
  );
  const [reachId, setReachId] = useState<string | null>(null);
  const [reachLoading, setReachLoading] = useState(false);
  const [reachError, setReachError] = useState<Error | string | null>(null);
  const [reachRetryKey, setReachRetryKey] = useState(0);
  // A player's river (StartMenu "Load river…" / the editor's Play) plays
  // through LevelLoader like `?level=`, with the run's map resolving to it.
  const userRiver = useSyncExternalStore(subscribeUserRiver, getActiveUserRiver, () => null);
  const [defaultMapRunKey, setDefaultMapRunKey] = useState(0);
  const [activeDefaultMapId, setActiveDefaultMapId] = useState<MapRegistryId>(() =>
    resolveInitialMapId(controlledMapId),
  );
  /** Suppress remount / snap when App mapId updates from a seamless handoff. */
  const seamlessHandoffRef = useRef(false);

  const activeDefaultMap = DEFAULT_MAPS[activeDefaultMapId] ?? DEFAULT_MAPS.meander;
  const journeyModeActive = isJourneyMode();
  const journeyDecision = useMemo(
    () => getJourneyCompletionDecision(activeDefaultMapId),
    [activeDefaultMapId],
  );
  const canContinueDefaultMap = journeyDecision.kind === 'continue';
  // The HUD names it in the player's language (ExperienceUI: journey.continueTo).
  const continueMapId = journeyDecision.kind === 'continue' ? journeyDecision.nextMapId : undefined;
  const isFinalMap = journeyDecision.kind === 'summary';
  // Shown only on the journey-complete overlay, so it is read when the journey
  // completes — after this run's best has been saved — and not before.
  const ghostBestScore = useMemo(
    () => (isFinalMap && isJourneyComplete ? getGhostBestScoreForMap(activeDefaultMapId) : 0),
    [activeDefaultMapId, isFinalMap, isJourneyComplete],
  );

  useEffect(() => {
    setForecastSamples(buildDefaultForecastSamples(launchHour));
  }, [launchHour]);

  // The river remembers its bed (#487 E): segments load the plane earlier runs
  // eroded and save theirs as they leave. A scripted, replay or league run starts on
  // the built floor and writes nothing, so two runs of one script meet one river.
  useEffect(() => {
    // An expedition's too: segment 7 of one seed is not segment 7 of the next.
    if (isFixedClockRun() || getExpeditionView().seed !== null) return undefined;
    setErosionStore({ load: loadErosionPlane, save: saveErosionPlane });
    window.addEventListener('pagehide', flushErosion);
    return () => {
      window.removeEventListener('pagehide', flushErosion);
      flushErosion();
      setErosionStore(null);
    };
  }, []);

  // Keep local map state in sync when App / StartMenu changes selection.
  useEffect(() => {
    if (!controlledMapId || controlledMapId === activeDefaultMapId) return;

    if (seamlessHandoffRef.current) {
      // App URL sync after seamless handoff — adopt id without remount/snap.
      setActiveDefaultMapId(controlledMapId);
      seamlessHandoffRef.current = false;
      return;
    }

    const targetMap = DEFAULT_MAPS[controlledMapId] ?? DEFAULT_MAPS.meander;
    setActiveDefaultMapId(controlledMapId);
    setCurrentSegmentIndex(targetMap.startIndex);
    setRespawnSegmentIndex(targetMap.startIndex);
    snapBiomeContext(targetMap.initialBiome);
    useGameStore.setState({ currentBiome: targetMap.initialBiome });
    if (!levelUrl && !reachId && !userRiver) {
      setDefaultMapRunKey((key) => key + 1);
    }
  }, [
    activeDefaultMapId,
    controlledMapId,
    levelUrl,
    reachId,
    userRiver,
    setCurrentSegmentIndex,
    setRespawnSegmentIndex,
    snapBiomeContext,
  ]);

  // A player's river starts at its own first segment, in its own biome.
  useEffect(() => {
    if (!userRiver) return;
    const riverMap = userRiverMapDefinition(userRiver, activeDefaultMapId);
    setCurrentSegmentIndex(riverMap.startIndex);
    setRespawnSegmentIndex(riverMap.startIndex);
    snapBiomeContext(riverMap.initialBiome);
    useGameStore.setState({ currentBiome: riverMap.initialBiome });
  }, [userRiver, activeDefaultMapId, setCurrentSegmentIndex, setRespawnSegmentIndex, snapBiomeContext]);

  useEffect(() => {
    if (levelUrl || reachId || userRiver) return;
    if (seamlessHandoffRef.current) return;

    // Only snap spawn/biome on hard map loads (TrackManager remount key), not
    // seamless handoffs that update activeDefaultMapId in place.
    const syncMapStartState = () => {
      setCurrentSegmentIndex(activeDefaultMap.startIndex);
      setRespawnSegmentIndex(activeDefaultMap.startIndex);
      const biome = runStartBiome(activeDefaultMap.initialBiome);
      snapBiomeContext(biome);
      useGameStore.setState({ currentBiome: biome });
    };

    syncMapStartState();
    const timeout = window.setTimeout(syncMapStartState, 0);
    return () => window.clearTimeout(timeout);
  }, [
    defaultMapRunKey,
    levelUrl,
    reachId,
    userRiver,
    snapBiomeContext,
    setCurrentSegmentIndex,
    setRespawnSegmentIndex,
    // intentional: read latest map from closure when remount key changes
    activeDefaultMap.initialBiome,
    activeDefaultMap.startIndex,
  ]);

  useEffect(() => {
    void debug.runStage('dataProcessing', () => {
      const params = queryParams();
      const levelParam = params.get('level');
      const levelUrlParam = params.get('levelUrl');
      const reachIdParam = params.get('reachId');

      if (levelParam) {
        setLevelUrl(`./levels/${levelParam}`);
        setIsLoadingLevel(true);
      } else if (levelUrlParam) {
        setLevelUrl(levelUrlParam);
        setIsLoadingLevel(true);
      } else if (reachIdParam) {
        setReachId(reachIdParam);
      }
    });
  }, [debug]);

  useEffect(() => {
    if (!debug.isStageEnabled('dataProcessing')) return;
    if (isLoadingLevel || reachLoading) {
      debug.setStageLoading('dataProcessing');
    } else {
      debug.setStageSuccess('dataProcessing');
    }
  }, [debug, isLoadingLevel, reachLoading]);

  useEffect(() => {
    if (!debug.isStageEnabled('reachStreaming')) return;
    if (reachLoading) {
      debug.setStageLoading('reachStreaming');
    } else if (reachError) {
      debug.setStageFailure('reachStreaming', reachError);
    } else {
      debug.setStageSuccess('reachStreaming');
    }
  }, [debug, reachError, reachLoading]);

  // Persist campaign progress once when a map journey completes.
  // commitTimedFinish() itself runs synchronously at the setJourneyComplete()
  // call sites (see performSeamlessMapHandoff below and TrackManager's
  // onSegmentEnter) — not here — so the PB commit lands before any component
  // can render isJourneyComplete=true and read a stale getRunBest().
  useEffect(() => {
    if (!isJourneyComplete) return;
    // A player's river finishes without unlocking the campaign map behind it.
    // Neither does an expedition, which has no end to reach.
    if (!getActiveUserRiver() && !activeDefaultMap.openEnded) markMapCompleted(activeDefaultMapId);
    commitJourneyScore();
  }, [isJourneyComplete, activeDefaultMap, activeDefaultMapId]);

  const handleLevelLoad = useCallback(
    (levelState: { biome?: { baseType?: string } } | null) => {
      void debug.runStage('dataProcessing', () => {
        setLoadedLevelState(levelState);
        setIsLoadingLevel(false);

        if (levelState?.biome?.baseType) {
          setBiomeContext(normalizeBiomeId(levelState.biome.baseType));
        }
      });
    },
    [debug, setBiomeContext],
  );

  // Biome only: the weather (glacial snow included) is the WeatherDirector's.
  const handleBiomeChange = useCallback(
    (newBiome: string, segmentIndex?: number) => {
      const biomeId = normalizeBiomeId(newBiome);
      setBiomeContext(biomeId, authoredBiomeTransitionSeconds(getRunMap().levelData, segmentIndex));
    },
    [setBiomeContext],
  );

  const handleLevelError = useCallback(
    (error: Error | string) => {
      debug.setStageFailure('dataProcessing', error);
      setLevelLoadError(error);
      setIsLoadingLevel(false);
    },
    [debug],
  );

  const handleRespawn = useCallback(() => {
    try {
      setIsWipeout(false);
      if (vehicleRef.current) {
        const spawn = respawnPoint(spawnPoints, respawnSegmentIndex);
        const fallback = {
          x: PLAYER_SPAWN.position[0],
          y: PLAYER_SPAWN.position[1],
          z: PLAYER_SPAWN.position[2],
        };
        const target = spawn ?? fallback;

        vehicleRef.current.setTranslation(target, true);
        vehicleRef.current.setLinvel({ x: 0, y: 0, z: 0 }, true);
        vehicleRef.current.setAngvel({ x: 0, y: 0, z: 0 }, true);
        resetScoreSystemState();
      }
    } catch (error) {
      debug.setStageFailure('stateManagement', error);
    }
  }, [debug, respawnSegmentIndex, setIsWipeout, spawnPoints, vehicleRef]);

  const teleportVehicleToStart = useCallback(() => {
    if (!vehicleRef.current) return;

    const target = {
      x: PLAYER_SPAWN.position[0],
      y: PLAYER_SPAWN.position[1],
      z: PLAYER_SPAWN.position[2],
    };

    vehicleRef.current.setTranslation(target, true);
    vehicleRef.current.setLinvel({ x: 0, y: 0, z: 0 }, true);
    vehicleRef.current.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }, [vehicleRef]);

  useLessonHost(vehicleRef, activeDefaultMapId);

  // `?screenshot=1` only: the headless harnesses' handle (src/harness/screenshotApi.ts, lazy).
  useScreenshotApi({
    vehicleRef,
    trackManagerRef,
    spawnPoints,
    currentSegmentIndex,
    mapStartIndex: activeDefaultMap.startIndex,
    setCurrentSegmentIndex,
    setRespawnSegmentIndex,
  });

  const resetDefaultMapRun = useCallback(
    (targetMapId: MapRegistryId) => {
      const targetMap = DEFAULT_MAPS[targetMapId] ?? DEFAULT_MAPS.meander;

      try {
        syncMapUrl(targetMapId);
        setLastMapId(targetMapId);
        hydrateStoreForRun(getActiveRunKey(targetMapId));
        // One hour for the new session and its forecast. The forecast used to
        // read the hour captured at the last render (and launchHour was not a
        // dependency), so a switch could forecast a different hour than the
        // session it started (#503 F).
        const runHour = getActiveLaunchHour();
        initRunSession({
          mapId: targetMapId,
          launchHour: runHour,
          // The day's weather and melt carry over a loop / restart; the script starts again.
          conditions: getRunSession()?.conditions,
          placedCacheIds: getRunSession()?.placedCacheIds ?? [],
          loadoutId: getRunSession()?.loadoutId,
          journeyMode: getRunSession()?.journeyMode,
        });
        useGameStore.getState().resetGameState();
        setIsWipeout(false);
        setActiveDefaultMapId(targetMapId);
        onMapChange?.(targetMapId);
        setCurrentSegmentIndex(targetMap.startIndex);
        setRespawnSegmentIndex(targetMap.startIndex);
        setWaterfallGravityMultiplier(1.0);
        snapBiomeContext(targetMap.initialBiome);
        useGameStore.setState({ currentBiome: targetMap.initialBiome, isPaused: false });
        setForecastSamples(buildDefaultForecastSamples(runHour));
        resetScoreSystemState();
        resetRunSession({
          biome: targetMap.initialBiome,
          flowSpeed: targetMap.id === 'meander' ? 2.2 : 0.25,
          segmentIndex: targetMap.startIndex,
        });
        teleportVehicleToStart();

        if (!levelUrl && !reachId) {
          setDefaultMapRunKey((key) => key + 1);
        }
      } catch (error) {
        debug.setStageFailure('stateManagement', error);
      }
    },
    [
      debug,
      levelUrl,
      onMapChange,
      reachId,
      setCurrentSegmentIndex,
      setIsWipeout,
      setRespawnSegmentIndex,
      setWaterfallGravityMultiplier,
      snapBiomeContext,
      teleportVehicleToStart,
    ],
  );

  /**
   * Seamless campaign handoff: no TrackManager remount, preserve vehicle
   * velocity + survival wetness/exposure, cross-fade biome, emit boundary events.
   */
  const performSeamlessMapHandoffCb = useCallback(
    (fromMapId: MapRegistryId, segmentIndex: number) =>
      performSeamlessMapHandoff(
        { trackManagerRef, seamlessHandoffRef, resetDefaultMapRun, setBiomeContext, setActiveDefaultMapId, onMapChange },
        fromMapId,
        segmentIndex,
      ),
    [onMapChange, resetDefaultMapRun, setBiomeContext, trackManagerRef],
  );

  const handleSeamlessHandoffFromTrack = useCallback(
    (info: { segmentIndex: number; fromMapId: MapRegistryId }) => {
      performSeamlessMapHandoffCb(info.fromMapId, info.segmentIndex);
    },
    [performSeamlessMapHandoffCb],
  );

  const handleLoopCurrentMap = useCallback(() => {
    resetDefaultMapRun(activeDefaultMapId);
  }, [activeDefaultMapId, resetDefaultMapRun]);

  const handleContinueJourney = useCallback(() => {
    const decision = getJourneyCompletionDecision(activeDefaultMapId);
    if (decision.kind !== 'continue') return;

    // Prefer seamless handoff (no Canvas / TrackManager remount). The next map starts after the
    // segment that finished this one — built well ahead of the player, so not theirs.
    const segmentIndex =
      trackManagerRef.current?.getCompletionSegment?.() ??
      useGameStore.getState().currentSegmentIndex ??
      DEFAULT_MAPS[activeDefaultMapId]?.startIndex ??
      0;
    const ok = performSeamlessMapHandoffCb(activeDefaultMapId, segmentIndex);
    if (!ok) {
      resetDefaultMapRun(decision.nextMapId);
    }
  }, [activeDefaultMapId, performSeamlessMapHandoffCb, resetDefaultMapRun, trackManagerRef]);

  const handleDefaultJourneyAction = useCallback(() => {
    const decision = getJourneyCompletionDecision(activeDefaultMapId);
    if (decision.kind === 'continue') {
      handleContinueJourney();
      return;
    }
    resetDefaultMapRun(activeDefaultMapId);
  }, [activeDefaultMapId, handleContinueJourney, resetDefaultMapRun]);

  const handleReturnToMenu = useCallback(() => {
    if (!activeDefaultMap.openEnded) setLastMapId(activeDefaultMapId);
    useGameStore.getState().resetGameState();
    onReturnToMenu?.();
  }, [activeDefaultMap, activeDefaultMapId, onReturnToMenu]);

  useEffect(() => {
    const trackedStages = ['physics', 'visualization', 'worldSystems', 'postProcessing', 'uiOverlay'] as const;
    trackedStages.forEach((stageId) => {
      if (debug.isStageEnabled(stageId)) {
        debug.setStageSuccess(stageId);
      }
    });
  }, [debug]);

  const stableSetForecastSamples = useCallback((samples: FlowForecastSample[]) => {
    setForecastSamples((prev) => (forecastSamplesEqual(prev, samples) ? prev : samples));
  }, []);

  return {
    levelUrl,
    userRiver,
    levelLoadError,
    isLoadingLevel,
    forecastSamples,
    launchHour,
    reachId,
    reachLoading,
    reachError,
    reachRetryKey,
    defaultMapRunKey,
    activeDefaultMapId,
    activeDefaultMap,
    canContinueDefaultMap,
    continueMapId,
    isFinalMap,
    ghostBestScore,
    /** Journey mode auto-handoffs at boundaries; single-map still seamless on Continue. */
    seamlessJourney: journeyModeActive,
    handleSeamlessHandoffFromTrack,
    handleLevelLoad,
    handleBiomeChange,
    handleLevelError,
    handleRespawn,
    handleLoopCurrentMap,
    handleContinueJourney,
    handleDefaultJourneyAction,
    handleReturnToMenu,
    setForecastSamples: stableSetForecastSamples,
    setLevelLoadError,
    setIsLoadingLevel,
    setLoadedLevelState,
    setReachLoading,
    setReachError,
    setReachRetryKey,
    loadedLevelState,
  };
}