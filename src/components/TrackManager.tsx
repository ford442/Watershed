import React, {
  useEffect,
  useRef,
  useState,
  forwardRef,
  useImperativeHandle,
} from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { TREADMILL_FRAME_PRIORITY } from '../constants/framePriority';
import TrackSegment from './TrackSegment';
import { SPARE_SLOT_SEGMENT_ID } from './TrackSegment/spareSlot';
import { InstancePoolHost } from '../rendering/instancing/InstancePools';
import { useNightMode } from '../hooks/useNightMode';
import { useVehicleTunerSim } from '../hooks/useVehicleTunerSim';
import { useVortexSim } from '../hooks/useVortexSim';
import {
  ProceduralMapManager,
  type MapManager,
  type SegmentRange,
  type LevelData,
} from '../systems/map/MapSystem';
import { createMapManager } from '../systems/map/createMapManager';
import { getExpeditionForecast } from '../systems/expedition/expeditionRun';
import { getActiveMap, getMapDefinition, type MapDefinition, type MapRegistryId } from '../maps/registry';
import { attachHandoffContinuation } from '../systems/journey/journeyContinuity';
import { getProceduralBaseSeed, getActiveRunKey } from '../utils/runContext';
import { commitTimedFinish } from '../systems/ghost/runFinish';
import { ChunkManager } from '../systems/map/ChunkManager';
import { EMPTY_POOL, snapshotPool, type PoolSnapshot } from './trackPoolSnapshot';
import { useTrackRockMaterial } from '../hooks/useTrackRockMaterial';
import {
  buildSegmentFrame,
  authoredGapT,
  clearSegmentFrames,
  publishSegmentFrames,
} from '../systems/map/segmentFrames';
import { POSITION_SANE, resolveActiveEnvelopeInto } from '../vehicles/RunnerVehicle/hooks/runnerAirControl';
import type { SegmentEnvelope } from '../systems/map/segmentFrames';

import { useGameStore } from '../systems/GameState';
import { samplesToForecastByIndex } from '../systems/map/flowForecast';
import type { NormalizedSegment } from '../systems/reach/ReachNormalizer';
import type { BiomeId } from '../configs/biomes';
import { gameEvents } from '../systems/events/GameEvents';
import { setSegmentFlow } from '../systems/water/segmentFlow';
import type { VehicleRigidBodyRef } from '../experience/types';

/** The camera's envelope, rewritten each frame (no per-frame object, #521 D). */
const cameraEnvelope: SegmentEnvelope = { yMin: 0, yMax: 0, segmentIndex: null, authored: false };

export interface TrackManagerRef {
  synthesizeSegmentEnter: (index: number) => void;
  isInitialized: () => boolean;
  getLastEnteredSegment: () => number;
  /** The segment that finished the map the treadmill is in; null before one has been built. */
  getCompletionSegment: () => number | null;
  /**
   * Generate the next segment now, ignoring the camera (spawn profiler / screenshot
   * harness only — headless the player cannot drive the treadmill).
   */
  appendSegmentForHarness: () => boolean;
  /**
   * Seamless map handoff: attach next map configs without remounting the
   * TrackManager React tree or wiping the live segment pool.
   */
  handoffToMap: (options: {
    nextMapId: MapRegistryId;
    plan: import('../systems/journey/journeyContinuity').HandoffPlan;
  }) => boolean;
}

export interface TrackManagerProps {
  onBiomeChange?: ((biome: BiomeId, segmentIndex?: number) => void) | undefined;
  raftRef?: React.RefObject<VehicleRigidBodyRef | null> | undefined;
  forecastSamples?: Array<{ state: string; [key: string]: unknown }>;
  reachSegments?: NormalizedSegment[] | null | undefined;
  reachId?: string | null | undefined;
  mapData?: LevelData | null;
  mapId?: MapRegistryId;
  mapDefinition?: MapDefinition;
  startIndex?: number;
  /** @deprecated Use mapId / mapDefinition instead */
  mapProgression?: SegmentRange[];
  /**
   * When true, journeyComplete segments trigger seamless handoff via
   * `onSeamlessHandoff` instead of pausing the run.
   */
  seamlessJourney?: boolean;
  /** Called when a journeyComplete segment is entered in seamless mode. */
  onSeamlessHandoff?: (info: {
    segmentIndex: number;
    fromMapId: MapRegistryId;
  }) => void;
}

const TrackManager = forwardRef<TrackManagerRef, TrackManagerProps>(function TrackManager(
  {
    onBiomeChange,
    raftRef,
    forecastSamples = [],
    reachSegments = null,
    reachId = null,
    mapData = null,
    mapId,
    mapDefinition,
    startIndex,
    mapProgression,
    seamlessJourney = false,
    onSeamlessHandoff,
  },
  ref
) {
  const resolvedMap = mapDefinition ?? (mapId ? getMapDefinition(mapId) : getActiveMap());
  const effectiveStartIndex = startIndex ?? resolvedMap.startIndex;
  // A handed-off treadmill keeps the start it was built with (#668 C): the next map's own
  // (the meander's is −3) is no reason to rebuild the river under the player.
  const handedOffRef = useRef<{ mapId: string; startIndex: number } | null>(null);
  const handedOff = handedOffRef.current?.mapId === resolvedMap.id ? handedOffRef.current : null;
  const treadmillStartIndex = handedOff?.startIndex ?? effectiveStartIndex;
  const effectiveLevelData = mapData ?? resolvedMap.levelData;
  const effectiveFallback =
    mapProgression ?? resolvedMap.fallbackProgression;
  const { continuation, openEnded, launchDrop } = resolvedMap;

  const { camera, scene } = useThree();
  const [pool, setPool] = useState<PoolSnapshot>(EMPTY_POOL);
  const { isNight } = useNightMode();
  // The vehicle tuner steps on SimCore (#577 A.2) for this mount.
  useVehicleTunerSim(raftRef);

  const chunkManagerRef = useRef<ChunkManager | null>(null);
  useVortexSim(raftRef, chunkManagerRef);
  /** Re-read the pool after the ChunkManager changed it (append, reset, treadmill step). */
  const refreshPool = () => setPool(snapshotPool(chunkManagerRef.current));
  const pendingSynthesizesRef = useRef<number[]>([]);
  const seamlessJourneyRef = useRef(seamlessJourney);
  seamlessJourneyRef.current = seamlessJourney;
  const onSeamlessHandoffRef = useRef(onSeamlessHandoff);
  onSeamlessHandoffRef.current = onSeamlessHandoff;
  const activeMapIdRef = useRef<MapRegistryId>(resolvedMap.id as MapRegistryId);
  activeMapIdRef.current = (mapId ?? resolvedMap.id) as MapRegistryId;
  const handoffInFlightRef = useRef(false);
  /** Set by handoffToMap so the mapId prop sync does not wipe the live pool. */
  const skipNextMapEffectResetRef = useRef(false);

  useImperativeHandle(ref, () => ({
    synthesizeSegmentEnter: (index: number) => {
      if (chunkManagerRef.current?.isInitialized()) {
        chunkManagerRef.current.synthesizeSegmentEnter(index);
      } else {
        pendingSynthesizesRef.current.push(index);
      }
    },
    isInitialized: () => chunkManagerRef.current?.isInitialized() ?? false,
    getLastEnteredSegment: () => chunkManagerRef.current?.getLastEnteredSegment?.() ?? -1,
    getCompletionSegment: () => (journeyHandledRef.current.size ? Math.max(...journeyHandledRef.current) : null),
    appendSegmentForHarness: () => chunkManagerRef.current?.appendForHarness() ?? false,
    handoffToMap: ({ nextMapId, plan }) => {
      const cm = chunkManagerRef.current;
      if (!cm?.isInitialized()) return false;

      const live = mapManagerRef.current;
      const manager =
        live instanceof ProceduralMapManager
          ? live
          : createMapManager({ openEnded, launchDrop }, effectiveLevelData, effectiveFallback);
      if (manager !== live) {
        mapManagerRef.current = manager;
        cm.setMapManager(manager);
      }

      attachHandoffContinuation(manager, plan);
      handedOffRef.current = { mapId: nextMapId, startIndex: treadmillStartIndex };
      activeMapIdRef.current = nextMapId;
      handoffInFlightRef.current = false;
      skipNextMapEffectResetRef.current = true;
      return true;
    },
  }));

  const forecastByIndexRef = useRef<Map<number, string>>(new Map());
  /** Segment indices whose `journeyComplete` has already been acted on. */
  const journeyHandledRef = useRef<Set<number>>(new Set());
  // Keep callbacks in refs so ChunkManager init does not tear down / rebuild the
  // pool when parent re-renders (e.g. Zustand setSpawnPoint during initializePool).
  // That remount loop caused "Maximum update depth exceeded" and a hard load freeze.
  const onBiomeChangeRef = useRef(onBiomeChange);
  onBiomeChangeRef.current = onBiomeChange;
  const weatherWetnessRef = useRef(0);
  const mapManagerRef = useRef<MapManager>(
    createMapManager({ continuation, openEnded, launchDrop }, effectiveLevelData, effectiveFallback),
  );
  const reachSegmentsRef = useRef(reachSegments);

  // Keep reachSegments ref in sync — soft update on append (seamless handoff),
  // hard reset only when the array identity is a full reload (null → data or shrink).
  useEffect(() => {
    const prev = reachSegmentsRef.current;
    reachSegmentsRef.current = reachSegments;

    const cm = chunkManagerRef.current;
    if (!cm?.isInitialized()) return;

    const prevLen = prev?.length ?? 0;
    const nextLen = reachSegments?.length ?? 0;
    const isAppend =
      prev &&
      reachSegments &&
      nextLen > prevLen &&
      prev[0]?.id === reachSegments[0]?.id;

    if (isAppend) {
      cm.setReachSegments(reachSegments);
      return;
    }

    journeyHandledRef.current.clear();
    cm.reset(reachSegments);
    cm.initializePool();
    refreshPool();
  }, [reachSegments]);

  // Weather wetness for the segments' surfaces — a ref, so a 10 Hz weather
  // write never re-renders the treadmill.
  useEffect(() => {
    weatherWetnessRef.current = useGameStore.getState().weather.rippleStrength;
    return useGameStore.subscribe((state) => {
      weatherWetnessRef.current = state.weather.rippleStrength;
    });
  }, []);

  const { rockMaterial, floorMaterial, normalMap } = useTrackRockMaterial(reachId);

  // Forecast updates — ChunkManager.applyLiveForecast remounts only when segment
  // states actually change (via onPoolChange). Do not force a full pool remount here.
  useEffect(() => {
    // An expedition's channels carry their own state; everywhere else the day's hours do.
    const nextForecastMap = getExpeditionForecast() ?? samplesToForecastByIndex(forecastSamples);
    forecastByIndexRef.current = nextForecastMap;

    if (chunkManagerRef.current && chunkManagerRef.current.isInitialized()) {
      chunkManagerRef.current.setForecastByIndex(nextForecastMap);
    }
  }, [forecastSamples]);

  useEffect(() => {
    if (skipNextMapEffectResetRef.current) {
      skipNextMapEffectResetRef.current = false;
      // Keep the live ProceduralMapManager that already has continuation attached.
      // Still point ChunkManager at it in case React remounted nothing.
      if (chunkManagerRef.current && mapManagerRef.current) {
        chunkManagerRef.current.setMapManager(mapManagerRef.current);
      }
      return;
    }

    mapManagerRef.current = createMapManager({ continuation, openEnded, launchDrop }, effectiveLevelData, effectiveFallback);
    if (chunkManagerRef.current?.isInitialized()) {
      journeyHandledRef.current.clear();
      chunkManagerRef.current.reset(reachSegmentsRef.current);
      chunkManagerRef.current.initializePool();
      refreshPool();
    }
  }, [effectiveLevelData, effectiveFallback, resolvedMap.id, continuation, openEnded, launchDrop]);

  // Initialize ChunkManager when material is ready
  useEffect(() => {
    if (!rockMaterial || chunkManagerRef.current?.isInitialized()) return;

    // Live segment geometry for segment-relative OOB envelopes and survival
    // waypoint anchors (segmentFrames.ts). Republished on every pool change.
    const publishFrames = () => {
      const segments = chunkManagerRef.current?.getActiveSegments?.() ?? [];
      publishSegmentFrames(
        segments.map((segment) =>
          buildSegmentFrame(
            segment.id,
            segment.segmentPath,
            mapManagerRef.current?.getChunkConfig?.(segment.id)?.safeZone,
            authoredGapT(mapManagerRef.current?.getChunkConfig?.(segment.id)),
            mapManagerRef.current?.getChunkConfig?.(segment.id)?.launchShelf,
          ),
        ),
      );
    };

    const callbacks = {
      onPoolChange: () => {
        publishFrames();
        refreshPool();
      },
      onBiomeChange: (biome: BiomeId, segmentIndex: number) => {
        onBiomeChangeRef.current?.(biome, segmentIndex);
      },
      onSegmentEnter: (index: number) => {
        const activeSegments = chunkManagerRef.current?.getActiveSegments?.() ?? [];
        const entered = activeSegments.find((s) => s.id === index);
        const flowSpeed = entered?.flowSpeed ?? 1.0;
        const gravityMultiplier = entered?.gravityMultiplier;
        // slipperiness is stored on the config, not the live SegmentData — read from map manager
        const segCfg = mapManagerRef.current?.getChunkConfig?.(index);
        const slipperiness =
          (segCfg?.slipperiness ?? 0) + (entered?.slipperinessAdd ?? 0);
        setSegmentFlow(flowSpeed, slipperiness);
        gameEvents.emit('segment-enter', {
          segmentIndex: index,
          flowSpeed,
          gravityMultiplier,
          slipperiness,
          segmentState: entered?.segmentState ?? 'Normal',
          surviveBonus: entered?.surviveBonus ?? 0,
          washedOutGap: Boolean(entered?.washedOutGap),
          forceVehicle: segCfg?.forceVehicle ?? null,
        });

        // Teleport harnesses replay entry without generation; the generated
        // path below normally handled this segment already (idempotent).
        checkJourneyComplete(index);
      },
      onSegmentGenerated: (index: number) => {
        // Journey completion stays on *generation*: the seamless handoff must
        // attach the next map before the treadmill builds past the final
        // segment, or fallback segments get spliced in ahead of it.
        checkJourneyComplete(index);
      },
    };

    function checkJourneyComplete(index: number) {
      if (journeyHandledRef.current.has(index)) return;
      const segmentConfig = mapManagerRef.current?.getChunkConfig?.(index);
      if (segmentConfig?.journeyComplete) journeyHandledRef.current.add(index);
      if (segmentConfig?.journeyComplete && !useGameStore.getState().isJourneyComplete) {
        if (seamlessJourneyRef.current && !handoffInFlightRef.current) {
          handoffInFlightRef.current = true;
          onSeamlessHandoffRef.current?.({
            segmentIndex: index,
            fromMapId: activeMapIdRef.current,
          });
        } else if (!seamlessJourneyRef.current) {
          // Commit the timed PB before the Zustand flip below — see the
          // matching comment in useExperienceWorld.performSeamlessMapHandoff.
          commitTimedFinish(getActiveRunKey(activeMapIdRef.current), activeMapIdRef.current);
          useGameStore.getState().setJourneyComplete();
        }
      }
    }

    journeyHandledRef.current.clear();
    chunkManagerRef.current = new ChunkManager({
      mapManager: mapManagerRef.current,
      reachSegments: reachSegmentsRef.current,
      forecastByIndex: forecastByIndexRef.current,
      callbacks,
      startIndex: treadmillStartIndex,
      proceduralBaseSeed: getProceduralBaseSeed(),
    });

    chunkManagerRef.current.initializePool();
    refreshPool();

    // Flush any synthesizeSegmentEnter calls that arrived before the
    // rockMaterial-gated initialization completed (e.g. screenshot teleport).
    const pending = pendingSynthesizesRef.current;
    if (pending.length > 0) {
      pendingSynthesizesRef.current = [];
      pending.sort((a, b) => a - b);
      pending.forEach((index) => {
        chunkManagerRef.current?.synthesizeSegmentEnter?.(index);
      });
    }

    return () => {
      chunkManagerRef.current?.dispose?.();
      chunkManagerRef.current = null;
      clearSegmentFrames();
      pendingSynthesizesRef.current = [];
    };
  }, [rockMaterial, reachSegments, treadmillStartIndex]);

  // Night mode: update scene fog and background
  useEffect(() => {
    if (!scene) return;

    const skyColor = isNight ? '#0a1428' : '#87ceeb';
    const fogColor = isNight ? '#1a2a4a' : '#a5d6ff';
    const fogNear = isNight ? 10 : 20;
    const fogFar = isNight ? 100 : 150;

    scene.background = new THREE.Color(skyColor);
    scene.fog = new THREE.Fog(fogColor, fogNear, fogFar);

    console.log(`[TrackManager] ${isNight ? '🌙 Night' : '☀️ Day'} mode activated`);
  }, [isNight, scene]);

  // Per-frame update: delegate generation and recycling to ChunkManager
  useFrame(() => {
    if (!chunkManagerRef.current?.isInitialized()) return;

    const { x, y, z } = camera.position;
    // Vertical sanity is relative to the segment under the camera: the track
    // descends far below any fixed y, and an absolute `y >= -80` gate froze the
    // treadmill a few segments into every map.
    const cameraFinite = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
    const envelope = cameraFinite ? resolveActiveEnvelopeInto(cameraEnvelope, camera.position) : null;
    const cameraSane =
      cameraFinite &&
      envelope !== null &&
      y >= envelope.yMin &&
      y <= envelope.yMax &&
      Math.abs(x) <= POSITION_SANE.xzMax &&
      Math.abs(z) <= POSITION_SANE.xzMax;
    if (!cameraSane) return;

    const result = chunkManagerRef.current.update(camera.position.z);

    if (result.poolChanged) {
      refreshPool();
    }
  }, TREADMILL_FRAME_PRIORITY);

  const { renderedSlots } = pool;

  return (
    <group name="track-manager">
      {/* One pool per decoration kind for every mounted segment (#595 B.1). */}
      <InstancePoolHost>
        {renderedSlots.map(({ slotIndex, active, segment }) => (
          <TrackSegment
            key={slotIndex}
            active={active}
            segmentId={segment?.id ?? SPARE_SLOT_SEGMENT_ID}
            rockMaterial={rockMaterial}
            floorMaterial={floorMaterial}
            rockNormalMap={normalMap}
            raftRef={raftRef}
            {...(segment || {})}
            segmentPath={segment?.segmentPath}
            segmentState={segment?.segmentState || 'Normal'}
            waterWidth={segment?.waterWidth}
            biome={segment?.biome || 'canyonSummer'}
            isNight={isNight}
            weatherWetnessRef={weatherWetnessRef}
            slipperiness={
              (mapManagerRef.current?.getChunkConfig?.(segment?.id ?? 0)?.slipperiness ?? 0) +
              (segment?.slipperinessAdd ?? 0)
            }
          />
        ))}
      </InstancePoolHost>
    </group>
  );
});

export default TrackManager;
