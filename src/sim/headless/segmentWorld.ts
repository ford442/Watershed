/**
 * segmentWorld.ts — what the treadmill's React tree does with a segment, as plain calls (#556 B.1).
 *
 * In the page a mounted `<TrackSegment>` builds its meshes and its physics plan (useGeometries →
 * segmentMeshBuild, planBuilder), publishes the plan (levelPlans) and the hull grid as the SWE bed
 * (bathymetrySampler), and registers its erosion plane (erosionField). Here the same builders and
 * the same registries are driven directly. The bodies are the run's `LevelPhysicsWorld`'s, the
 * class the page steps (#657): this file makes none.
 *
 * The prop derivations below (canyon / water width, channel profile, tube profile) are
 * TrackSegment's, read for the same SegmentData. They are a copy: TrackSegment is a component and
 * a headless run cannot mount it. A change to those derivations there must be made here too
 * (the campaign pin — headless.campaign.test.ts — fails when they drift).
 */
import { buildChannelProfile } from '../../components/TrackSegment/channelProfile';
import { resolveTubeProfile } from '../../components/TrackSegment/hooks/geometryBuilders';
import { placementInputFor } from '../../components/TrackSegment/hooks/usePlacementData';
import { isGlacialBiome, getTrackBiomeProfile } from '../../configs/TrackBiomes';
import { normalizeBiomeId } from '../../configs/biomes';
import { publishLevelFloor, publishLevelPlan, withdrawLevelPlan } from '../../physics/levelWorld/levelPlans';
import { buildSegmentPhysicsPlan } from '../../physics/levelWorld/planBuilder';
import { hullFloor, readPlan, type LevelPhysicsPlan } from '../../physics/levelWorld/planFormat';
import { segmentPhysicsInput } from '../../physics/levelWorld/planInput';
import { CANYON_VISUAL_SEGMENTS_X, type GeometryBuildContext, type SegmentMeshBuffers } from '../../terrain/segmentMeshBuild';
import { buildSegmentMeshBuffers } from '../../terrain/segmentMeshAssemble';
import { buildSegmentPlacements } from '../../terrain/placement';
import { erodeSegmentMeshes } from '../../terrain/erosion';
import { getRunHydro } from '../../systems/journey/runHydro';
import type { SegmentData } from '../../systems/map/ChunkManager';
import {
  createSegmentBathymetrySource,
  registerSegmentBathymetry,
  unregisterSegmentBathymetry,
} from '../../systems/water/bathymetrySampler';
import {
  getSegmentErosion,
  getSegmentErosionVersion,
  registerSegmentErosion,
  unregisterSegmentErosion,
} from '../../systems/water/erosionField';

/** Placements feed the plan only through authored rocks (the columns), so only a segment with some builds them. */
const authorsRocks = (segment: SegmentData): boolean => Array.isArray(segment.config?.decorations?.['rocks']);

/** TrackSegment's derivation of the builders' context from a treadmill segment. */
export function segmentBuildContext(segment: SegmentData, slipperiness = 0): GeometryBuildContext {
  const biomeId = normalizeBiomeId(segment.biome);
  const biomeProfile = getTrackBiomeProfile(biomeId);
  const isSlotCanyon = biomeProfile.id === 'slotCanyon';
  const canyonWidth = isSlotCanyon ? biomeProfile.canyonWidth : segment.width;
  const waterWidth =
    segment.waterWidth ?? (segment.type === 'pond' ? Math.max(45, biomeProfile.waterWidth) : biomeProfile.waterWidth);
  const isGlacier = isGlacialBiome(biomeId, biomeProfile);
  return {
    segmentPath: segment.segmentPath,
    segmentId: segment.id,
    canyonWidth,
    waterWidth,
    biome: biomeId,
    channelProfile: buildChannelProfile({
      segmentId: segment.id,
      pathLength: segment.segmentPath.getLength(),
      waterWidth,
      segmentType: segment.type,
      isSlotCanyon,
    }),
    isSlotCanyon,
    isGlacier,
    biomeProfile,
    tubeProfile: resolveTubeProfile({ isGlacier, biome: biomeId, type: segment.type, canyonWidth }),
    placement: authorsRocks(segment)
      ? placementInputFor({ type: segment.type, biome: biomeId, biomeProfile, config: segment.config, flowSpeed: segment.flowSpeed })
      : null,
    physics: segmentPhysicsInput(
      {
        segmentId: segment.id,
        type: segment.type,
        flowSpeed: segment.flowSpeed,
        rockDensity: segment.rockDensity,
        width: segment.width,
        waterWidth: segment.waterWidth,
        segmentState: segment.segmentState,
        slipperiness,
        openFloor: Boolean(segment.config?.openFloor),
        washedOutGap: Boolean(segment.config?.washedOutGap),
        hasBridge: Boolean(segment.config?.hasBridge),
        biomeProfile,
        obstacles: segment.config?.obstacles,
      },
      getRunHydro(),
    ),
  };
}

interface Mounted {
  segment: SegmentData;
  /** Meshes as built (never eroded). */
  built: SegmentMeshBuffers;
  plan: LevelPhysicsPlan | null;
  /** The erosion version the live hull was built from. */
  erosionVersion: number;
}

export class SegmentWorld {
  private readonly mounted = new Map<number, Mounted>();

  /** True when `segment` (this very object) is the live occupant of its id. */
  has(segment: SegmentData): boolean {
    return this.mounted.get(segment.id)?.segment === segment;
  }

  /** Segment ids currently mounted. */
  ids(): number[] {
    return [...this.mounted.keys()];
  }

  /**
   * Mount a segment (replacing the id's previous occupant, as a recycled treadmill
   * slot does). `slipperiness` is the map config's plus the segment's own add.
   */
  mount(segment: SegmentData, slipperiness: number): void {
    this.unmount(segment.id);
    const ctx = segmentBuildContext(segment, slipperiness);
    const built = buildSegmentMeshBuffers(ctx);
    const placements = ctx.placement ? buildSegmentPlacements(ctx, ctx.placement) : null;
    const plan = ctx.physics ? readPlan(buildSegmentPhysicsPlan(ctx, ctx.physics, built.collision, placements)) : null;
    this.mounted.set(segment.id, { segment, built, plan, erosionVersion: 0 });
    if (built.bed) registerSegmentErosion(segment.id, built.bed, null);
    publishBed(segment.id, built);
    if (plan) publishLevelPlan(plan);
  }

  unmount(segmentId: number): void {
    const entry = this.mounted.get(segmentId);
    if (!entry) return;
    if (entry.plan) withdrawLevelPlan(entry.plan);
    unregisterSegmentBathymetry(segmentId);
    unregisterSegmentErosion(segmentId);
    this.mounted.delete(segmentId);
  }

  /**
   * The floor the river has worked: segments whose erosion version moved are
   * rebuilt from their uneroded meshes (hull, bed and collider together), as
   * useGeometries does when `useSyncExternalStore` hands it the new version.
   * Returns how many were rebuilt.
   */
  refreshErosion(): number {
    let rebuilt = 0;
    for (const entry of this.mounted.values()) {
      const { id } = entry.segment;
      const version = getSegmentErosionVersion(id);
      if (version === entry.erosionVersion) continue;
      entry.erosionVersion = version;
      const erosion = getSegmentErosion(id);
      const asBuilt = !erosion || entry.built.bed !== erosion.bed || version === 0;
      const meshes = asBuilt ? entry.built : erodeSegmentMeshes(entry.built, erosion.applied, CANYON_VISUAL_SEGMENTS_X);
      publishBed(id, meshes);
      publishLevelFloor(id, asBuilt ? null : hullFloor(meshes.collision));
      rebuilt += 1;
    }
    return rebuilt;
  }

  dispose(): void {
    for (const id of this.ids()) this.unmount(id);
  }
}

/** The segment's live hull as the SWE bed. */
function publishBed(segmentId: number, meshes: SegmentMeshBuffers): void {
  const source = createSegmentBathymetrySource(segmentId, meshes.bed);
  if (source) registerSegmentBathymetry(segmentId, source);
  else unregisterSegmentBathymetry(segmentId);
}
