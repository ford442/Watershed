import React, { useEffect, useLayoutEffect, useMemo } from 'react';
import { WATER_LEVEL } from '../../constants/game';
import { getTrackBiomeProfile } from '../../configs/TrackBiomes';
import { normalizeBiomeId, type BiomeId } from '../../configs/biomes';
import { preloadBiomeAssets } from '../../assets/biomePacks';
import { buildChannelProfile } from './channelProfile';
import type { ChannelProfileSample, SegmentKind, TrackSegmentProps } from './types';

import { usePlacementData, usePlacementInput } from './hooks/usePlacementData';
import { useGeometries } from './hooks/useGeometries';
import { SPARE_SLOT_SEGMENT_ID } from './spareSlot';
import { segmentPhysicsInput } from '../../physics/levelWorld/planInput';
import { getRunHydro } from '../../systems/journey/runHydro';
import { TrackSegmentMeshes } from './TrackSegmentMeshes';
import { PoolOrdinalContext } from '../../rendering/instancing/InstancePools';
import {
  noteSegmentBuilt,
  noteSegmentCommitStart,
  noteSegmentCommitted,
  noteSegmentEffectsStart,
  noteSegmentMounted,
  spawnTimingStart,
} from '../../terrain/spawnTiming';

/**
 * TrackSegment's first leaf (#620 B.1): React runs its layout effect before any
 * other in the subtree and its passive effect likewise, so the two mark where
 * the commit and the passive flush begin. Null checks unless a trace records.
 */
function SegmentCommitProbe({ segmentKey }: { segmentKey: object | null | undefined }) {
  useLayoutEffect(() => noteSegmentCommitStart(segmentKey), [segmentKey]);
  useEffect(() => noteSegmentEffectsStart(segmentKey), [segmentKey]);
  return null;
}

export default function TrackSegment({
  segmentId = SPARE_SLOT_SEGMENT_ID,
  type = 'normal',
  segmentPath,
  width = 28,
  waterWidth: waterWidthOverride,
  active = true,
  rockMaterial,
  floorMaterial,
  biome = 'canyonSummer',
  waterMaterial,
  flowSpeed = 1.0,
  config = {},
  showDebug = false,
  waterLevel = WATER_LEVEL,
  segmentState = 'Normal',
  slipperiness = 0,
  particleCount,
  particleDensity,
  raftRef,
  isNight = false,
  flowMap,
  verticalBias = 0,
  weatherWetnessRef,
  rockDensity,
  buildAhead = false,
}: TrackSegmentProps) {
  const spawnStart = spawnTimingStart();
  const biomeId: BiomeId = typeof biome === 'string' ? normalizeBiomeId(biome) : biome;
  // #597 D.1: a segment joins the treadmill several segments ahead of the player, so its biome's
  // pack starts streaming (and parsing on the sim worker) a reach before the boundary.
  useEffect(() => {
    if (active) preloadBiomeAssets(biomeId);
  }, [active, biomeId]);
  const biomeProfile = useMemo(() => getTrackBiomeProfile(biomeId), [biomeId]);
  const segmentType = type as SegmentKind;

  const pathLength = useMemo(() => {
    if (!segmentPath) return 0;
    return segmentPath.getLength();
  }, [segmentPath]);

  const canyonWidth = biomeProfile.id === 'slotCanyon' ? biomeProfile.canyonWidth : width;
  const waterWidth =
    waterWidthOverride ??
    (segmentType === 'pond' ? Math.max(45, biomeProfile.waterWidth) : biomeProfile.waterWidth);
  const isSlotCanyon = biomeProfile.id === 'slotCanyon';

  const channelProfile = useMemo(
    (): ChannelProfileSample[] =>
      !active || !segmentPath ? [] : buildChannelProfile({ segmentId, pathLength, waterWidth, segmentType, isSlotCanyon }),
    [active, segmentId, segmentPath, pathLength, waterWidth, segmentType, isSlotCanyon],
  );

  const placementInput = usePlacementInput({ type: segmentType, biome: biomeId, biomeProfile, config, flowSpeed });

  // The raw props: the plan's obstacle rows read the segment as authored, not its biome defaults.
  const physicsInput = useMemo(
    () =>
      active
        ? segmentPhysicsInput(
            {
              segmentId,
              type,
              flowSpeed,
              rockDensity,
              width,
              waterWidth: waterWidthOverride,
              segmentState,
              slipperiness,
              openFloor: Boolean(config?.openFloor),
              washedOutGap: Boolean(config?.washedOutGap),
              hasBridge: Boolean(config?.hasBridge),
              biomeProfile,
              obstacles: config?.obstacles,
            },
            getRunHydro(),
          )
        : null,
    [
      active,
      segmentId,
      type,
      flowSpeed,
      rockDensity,
      width,
      waterWidthOverride,
      segmentState,
      slipperiness,
      config?.openFloor,
      config?.washedOutGap,
      config?.hasBridge,
      config?.obstacles,
      biomeProfile,
    ],
  );

  const geometryStart = spawnTimingStart();
  const {
    source: geometrySource,
    placements,
    canyonGeometry,
    physicsPlan,
    wallShellGeometry,
    waterGeometry,
    waterfallPos,
    plungeImpactPlacement,
  } = useGeometries({
    active,
    segmentPath,
    segmentId,
    type: segmentType,
    channelProfile,
    biomeProfile,
    isSlotCanyon,
    placementInput,
    physicsInput,
    canyonWidth,
    waterWidth,
    biome: biomeId,
    buildAhead,
  });
  const placementData = usePlacementData(placements, { segmentId, type: segmentType, biome: biomeId, biomeProfile });

  // #487 B spawn profile (no-op without ?spawnProfile=1).
  if (active && canyonGeometry) {
    noteSegmentBuilt(segmentPath, spawnStart, {
      segmentId,
      biome: biomeId,
      source: geometrySource,
      geometryMs: geometryStart ? spawnTimingStart() - geometryStart : 0,
    });
  }
  useLayoutEffect(() => {
    if (active && canyonGeometry) noteSegmentCommitted(segmentPath);
  }, [active, canyonGeometry, segmentPath]);
  useEffect(() => {
    if (active && canyonGeometry) noteSegmentMounted(segmentPath);
  }, [active, canyonGeometry, segmentPath]);

  if (
    !active ||
    !rockMaterial ||
    !canyonGeometry ||
    !wallShellGeometry ||
    !waterGeometry
  ) {
    return null;
  }

  return (
    <PoolOrdinalContext.Provider value={segmentId}>
      <SegmentCommitProbe segmentKey={segmentPath} />
      <TrackSegmentMeshes
        segmentId={segmentId}
        type={segmentType}
        segmentPath={segmentPath}
        pathLength={pathLength}
        canyonWidth={canyonWidth}
        waterWidth={waterWidth}
        active={active}
        rockMaterial={rockMaterial}
        floorMaterial={floorMaterial}
        biome={biomeId}
        waterMaterial={waterMaterial}
        flowSpeed={flowSpeed}
        config={config}
        showDebug={showDebug}
        placementData={placementData}
        canyonGeometry={canyonGeometry}
        physicsPlan={physicsPlan}
        wallShellGeometry={wallShellGeometry}
        waterGeometry={waterGeometry}
        waterfallPos={waterfallPos}
        plungeImpactPlacement={plungeImpactPlacement}
        isSlotCanyon={isSlotCanyon}
        waterLevel={waterLevel}
        segmentState={segmentState}
        particleCount={particleCount}
        particleDensity={particleDensity}
        raftRef={raftRef}
        isNight={isNight}
        flowMap={flowMap}
        verticalBias={verticalBias}
        weatherWetnessRef={weatherWetnessRef}
      />
    </PoolOrdinalContext.Provider>
  );
}
