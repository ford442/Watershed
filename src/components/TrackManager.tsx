import React, {
  useEffect,
  useRef,
  useState,
  forwardRef,
  useImperativeHandle,
} from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import TrackSegment from './TrackSegment';
import { SPARE_SLOT_SEGMENT_ID } from './TrackSegment/spareSlot';
import PooledObstacles from './PooledObstacles';
import { InstancePoolHost } from '../rendering/instancing/InstancePools';
import { useNightMode } from '../hooks/useNightMode';
import { useVehicleTunerSim } from '../hooks/useVehicleTunerSim';
import {
  ProceduralMapManager,
  type MapManager,
  type SegmentRange,
  type LevelData,
} from '../systems/map/MapSystem';
import { getActiveMap, getMapDefinition, type MapDefinition, type MapRegistryId } from '../maps/registry';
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

import { createObstaclePool } from '../systems/pools/ObstaclePool';
import { useGameStore } from '../systems/GameState';
import { samplesToForecastByIndex } from '../systems/map/flowForecast';
import VortexForceSystem from '../systems/water/VortexForceSystem';
import type { NormalizedSegment } from '../systems/reach/ReachNormalizer';
import type { BiomeId } from '../configs/biomes';
import { gameEvents } from '../systems/events/GameEvents';
import { debugTapsEnabled, setDebugTap } from '../debug/debugTaps';
import { setSegmentFlow } from '../systems/water/segmentFlow';
import type { VehicleRigidBodyRef } from '../experience/types';

/** The camera's envelope, rewritten each frame (no per-frame object, #521 D). */
const cameraEnvelope: SegmentEnvelope = { yMin: 0, yMax: 0, segmentIndex: null, authored: false };

export interface TrackManagerRef {
  synthesizeSegmentEnter: (index: number) => void;
  isInitialized: () => boolean;
  getLastEnteredSegment: () => number;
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
  onBiomeChange?: (biome: BiomeId, segmentIndex?: number) => void;
  raftRef?: React.RefObject<VehicleRigidBodyRef | null>;
  forecastSamples?: Array<{ state: string; [key: string]: unknown }>;
  reachSegments?: NormalizedSegment[] | null;
  reachId?: string | null;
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
  const effectiveLevelData = mapData ?? resolvedMap.levelData;
  const effectiveFallback =
    mapProgression ?? resolvedMap.fallbackProgression;

  const { camera, scene } = useThree();
  const [pool, setPool] = useState<PoolSnapshot>(EMPTY_POOL);
  const { isNight } = useNightMode();
  // The vehicle tuner steps on SimCore (#577 A.2) for this mount.
  useVehicleTunerSim(raftRef);

  const chunkManagerRef = useRef<ChunkManager | null>(null);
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
    appendSegmentForHarness: () => {
      const appended = chunkManagerRef.current?.appendForHarness() ?? false;
      if (appended) refreshPool();
      return appended;
    },
    handoffToMap: ({ nextMapId, plan }) => {
      const cm = chunkManagerRef.current;
      if (!cm?.isInitialized()) return false;

      const nextDef = getMapDefinition(nextMapId);
      let manager = mapManagerRef.current;
      if (!(manager instanceof ProceduralMapManager)) {
        manager = new ProceduralMapManager(
          effectiveLevelData,
          effectiveFallback,
          {},
          null,
        );
        mapManagerRef.current = manager;
        cm.setMapManager(manager);
      }

      (manager as ProceduralMapManager).attachContinuation(
        {
          levelData: nextDef.levelData,
          startIndex: plan.toMapLocalStartIndex,
        },
        {
          globalStartIndex: plan.nextMapStartIndex,
          widthBlend: plan.widthBlend,
        },
      );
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
    new ProceduralMapManager(
      effectiveLevelData,
      effectiveFallback,
      {},
      resolvedMap.continuation ?? null,
    ),
  );
  const reachSegmentsRef = useRef(reachSegments);
  const obstaclePoolRef = useRef(createObstaclePool(16));
  const [pooledObstacleSlots, setPooledObstacleSlots] = useState(() => obstaclePoolRef.current.getSnapshot());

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
    const nextForecastMap = samplesToForecastByIndex(forecastSamples);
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

    mapManagerRef.current = new ProceduralMapManager(
      effectiveLevelData,
      effectiveFallback,
      {},
      resolvedMap.continuation ?? null,
    );
    if (chunkManagerRef.current?.isInitialized()) {
      journeyHandledRef.current.clear();
      chunkManagerRef.current.reset(reachSegmentsRef.current);
      chunkManagerRef.current.initializePool();
      refreshPool();
    }
  }, [effectiveLevelData, effectiveFallback, resolvedMap.id, resolvedMap.continuation]);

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
      startIndex: effectiveStartIndex,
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
  }, [rockMaterial, reachSegments, effectiveStartIndex]);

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
  });

  const { renderedSlots, activeSegments } = pool;

  useEffect(() => {
    obstaclePoolRef.current.syncSegments(activeSegments);
    setPooledObstacleSlots(obstaclePoolRef.current.getSnapshot());
  }, [activeSegments]);

  useEffect(() => {
    if (!debugTapsEnabled()) return;
    setDebugTap('obstaclePool', {
      size: pooledObstacleSlots.length,
      active: pooledObstacleSlots.filter((slot) => slot.active).length,
      types: pooledObstacleSlots.reduce((acc: Record<string, number>, slot) => {
        if (slot.active) acc[slot.type] = (acc[slot.type] || 0) + 1;
        return acc;
      }, {}),
    });
  }, [pooledObstacleSlots]);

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
            usePooledStaticObstacles
            slipperiness={
              (mapManagerRef.current?.getChunkConfig?.(segment?.id ?? 0)?.slipperiness ?? 0) +
              (segment?.slipperinessAdd ?? 0)
            }
          />
        ))}
      </InstancePoolHost>

      <PooledObstacles slots={pooledObstacleSlots} rockMaterial={rockMaterial} />
      {raftRef && <VortexForceSystem targetRef={raftRef} segments={activeSegments} />}
    </group>
  );
});

export default TrackManager;
