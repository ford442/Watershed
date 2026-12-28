/**
 * Real treadmill segments for terrain tests: every registered map walked
 * through ChunkManager exactly as the runtime does, each segment turned into
 * the GeometryBuildContext TrackSegment builds. Shared by placementParity and
 * the strict-buffers goldens (#574 D.5).
 */

import { ChunkManager } from '../../systems/map/ChunkManager';
import { DEFAULT_MAP_CONFIG, ProceduralMapManager } from '../../systems/map/MapSystem';
import type { SegmentData } from '../../systems/map/ChunkManager';
import { getMapDefinition, type MapRegistryId } from '../../maps/registry';
import { getTrackBiomeProfile, isGlacialBiome } from '../../configs/TrackBiomes';
import { normalizeBiomeId } from '../../configs/biomes';
import { resolveTubeProfile } from '../../components/TrackSegment/hooks/geometryBuilders';
import { buildChannelProfile } from '../../components/TrackSegment/channelProfile';
import { placementInputFor } from '../../components/TrackSegment/hooks/usePlacementData';
import type { GeometryBuildContext } from '../segmentMeshBuild';
import type { SegmentPlacementInput } from '../placement/inputs';

export interface BuiltSegment {
  mapId: MapRegistryId;
  segment: SegmentData;
  ctx: GeometryBuildContext;
  input: SegmentPlacementInput;
}

/** The context TrackSegment builds for `segment` (index.tsx + useGeometries + usePlacementInput). */
function contextFor(mapId: MapRegistryId, segment: SegmentData): BuiltSegment {
  const biome = normalizeBiomeId(segment.biome);
  const biomeProfile = getTrackBiomeProfile(biome);
  const isSlotCanyon = biomeProfile.id === 'slotCanyon';
  const canyonWidth = isSlotCanyon ? biomeProfile.canyonWidth : segment.width ?? 28;
  const waterWidth =
    segment.waterWidth ?? (segment.type === 'pond' ? Math.max(45, biomeProfile.waterWidth) : biomeProfile.waterWidth);
  const isGlacier = isGlacialBiome(biome, biomeProfile);
  const pathLength = segment.segmentPath.getLength();
  const ctx: GeometryBuildContext = {
    segmentPath: segment.segmentPath,
    segmentId: segment.id,
    canyonWidth,
    waterWidth,
    biome,
    channelProfile: buildChannelProfile({ segmentId: segment.id, pathLength, waterWidth, segmentType: segment.type, isSlotCanyon }),
    isSlotCanyon,
    isGlacier,
    biomeProfile,
    tubeProfile: resolveTubeProfile({ isGlacier, biome, type: segment.type, canyonWidth }),
  };
  const input = {
    ...placementInputFor({ type: segment.type, biome, biomeProfile, config: segment.config, flowSpeed: segment.flowSpeed ?? 1 }),
    mapId,
  };
  return { mapId, segment, ctx: { ...ctx, placement: input }, input };
}

export const LATE_INDEX = 20;

/** First 12 segments of the map's treadmill and one at index ≥ 20. */
export function walkMap(mapId: MapRegistryId): BuiltSegment[] {
  const seen = walkSegments(mapId, (ids) => ids.size >= 12 && [...ids.keys()].some((k) => k >= LATE_INDEX));
  const ids = [...seen.keys()].sort((a, b) => a - b);
  const pick = [...ids.slice(0, 12), ids.find((id) => id >= LATE_INDEX)].filter((id): id is number => id !== undefined);
  return pick.map((id) => contextFor(mapId, seen.get(id)!));
}

/** The treadmill's segments of a map, by id, walked until `done`. */
export function walkSegments(mapId: MapRegistryId, done: (seen: ReadonlyMap<number, SegmentData>) => boolean): Map<number, SegmentData> {
  const def = getMapDefinition(mapId);
  const manager = new ProceduralMapManager(def.levelData, def.fallbackProgression, {}, def.continuation ?? null);
  const chunks = new ChunkManager({ mapManager: manager, startIndex: def.startIndex, proceduralBaseSeed: DEFAULT_MAP_CONFIG.seed });
  chunks.initializePool();
  const seen = new Map<number, SegmentData>();
  const record = () => chunks.getActiveSegments().forEach((s) => seen.has(s.id) || seen.set(s.id, s));
  record();
  let cursor = def.startIndex;
  for (let step = 0; step < 200 && !done(seen); step += 1) {
    const active = chunks.getActiveSegments();
    const segment = active.find((s) => s.id === cursor) ?? active.at(-1)!;
    chunks.update(segment.segmentPath.getPoint(0.5).z);
    record();
    cursor += 1;
  }
  chunks.dispose();
  return seen;
}

