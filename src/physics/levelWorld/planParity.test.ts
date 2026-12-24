/**
 * The worker's plan is the main thread's, byte for byte, for every map's first 40 segments
 * (#657 A.2): one description of the level, wherever it is built. The headless treadmill builds
 * the same bytes too, though it lays props only where the segment authors rocks.
 */
import { TRESTLE_DECK_HEIGHT } from '../../systems/lumber/trestleSpan';
import { WATER_LEVEL } from '../../constants/game';
import { getTrackBiomeProfile } from '../../configs/TrackBiomes';
import { mapRegistryIds } from '../../maps/registry';
import { segmentBuildContext } from '../../sim/headless/segmentWorld';
import { createSimWorkerCore } from '../../sim/simWorkerCore';
import type { SimWorkerResponse } from '../../sim/simWorkerProtocol';
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import { buildSegmentPlacements } from '../../terrain/placement';
import { placementInputFor } from '../../components/TrackSegment/hooks/usePlacementData';
import { buildSegmentMeshBuffers } from '../../terrain/segmentMeshAssemble';
import { segmentMeshSpec, type GeometryBuildContext } from '../../terrain/segmentMeshBuild';
import { walkSegments } from '../../terrain/__tests__/segmentWalk';
import type { SegmentData } from '../../systems/map/ChunkManager';
import { buildSegmentPhysicsPlan } from './planBuilder';
import { physicsPlanDigest, planBodiesOfKind, PlanField, PlanKind, planValue, readPlan } from './planFormat';

const SEGMENTS = 40;

/** What the page builds the segment from: every prop, not only the authored rocks. */
function pageContext(segment: SegmentData): GeometryBuildContext {
  const ctx = segmentBuildContext(segment);
  const { biome } = ctx;
  const biomeProfile = getTrackBiomeProfile(biome);
  return {
    ...ctx,
    placement: placementInputFor({ type: segment.type, biome, biomeProfile, config: segment.config, flowSpeed: segment.flowSpeed }),
  };
}

function build(ctx: GeometryBuildContext): ArrayBuffer {
  const placements = ctx.placement ? buildSegmentPlacements(ctx, ctx.placement) : null;
  return buildSegmentPhysicsPlan(ctx, ctx.physics!, buildSegmentMeshBuffers(ctx).collision, placements);
}

function buildOnWorker(ctx: GeometryBuildContext): ArrayBuffer | null {
  const responses: SimWorkerResponse[] = [];
  // BUILD_TILE never touches the native module.
  const core = createSimWorkerCore({} as WatershedNativeModule, (response) => responses.push(response));
  core.handle({ type: 'BUILD_TILE', seq: 1, spec: structuredClone(segmentMeshSpec(ctx)) });
  core.dispose();
  const tile = responses.find((r) => r.type === 'TILE');
  return tile?.type === 'TILE' ? tile.physicsPlan : null;
}

describe('one physics plan per segment, wherever it is built', () => {
  it.each(mapRegistryIds())('%s: worker = main thread = headless over the first 40 segments', (mapId) => {
    const walked = walkSegments(mapId, (seen) => seen.size >= SEGMENTS);
    const segments = [...walked.values()].sort((a, b) => a.id - b.id).slice(0, SEGMENTS);
    expect(segments).toHaveLength(SEGMENTS);
    let bodies = 0;
    for (const segment of segments) {
      const ctx = pageContext(segment);
      const main = build(ctx);
      const worker = buildOnWorker(ctx);
      expect(worker, `segment ${segment.id}`).not.toBeNull();
      expect(physicsPlanDigest(worker!), `segment ${segment.id}`).toBe(physicsPlanDigest(main));
      expect(new Uint8Array(worker!), `segment ${segment.id}`).toEqual(new Uint8Array(main));
      expect(physicsPlanDigest(build(segmentBuildContext(segment))), `segment ${segment.id} headless`).toBe(physicsPlanDigest(main));

      const plan = readPlan(main)!;
      expect(plan.segmentId).toBe(segment.id);
      expect(plan.bodies.every(Number.isFinite)).toBe(true);
      // Something floats in every segment of every map.
      expect(planBodiesOfKind(plan, PlanKind.DEBRIS).length).toBeGreaterThan(0);
      bodies += plan.bodyCount;
    }
    expect(bodies).toBeGreaterThan(SEGMENTS);
  });

  it("the lumber trestle's boards stand on the segment's own water sheet", () => {
    const walked = walkSegments('lumber', (seen) => seen.size >= SEGMENTS);
    const bridged = [...walked.values()].filter((s) => s.config?.hasBridge);
    expect(bridged.length).toBeGreaterThan(0);
    for (const segment of bridged) {
      const ctx = pageContext(segment);
      // A morning launch: an evening flood takes the whole deck.
      const plan = readPlan(build({ ...ctx, physics: { ...ctx.physics!, trestleWashout: 0.25 } }))!;
      const planks = planBodiesOfKind(plan, PlanKind.PLANK);
      expect(planks.length).toBeGreaterThan(0);
      const ys = segment.segmentPath.getPoints(64).map((p) => p.y + WATER_LEVEL + TRESTLE_DECK_HEIGHT);
      for (const i of planks) {
        const y = planValue(plan, i, PlanField.PY);
        expect(y).toBeGreaterThanOrEqual(Math.min(...ys) - 0.01);
        expect(y).toBeLessThanOrEqual(Math.max(...ys) + 0.01);
        expect(planValue(plan, i, PlanField.BREAK_SPEED)).toBeGreaterThan(0);
      }
    }
  });
});

describe('the plan buffer', () => {
  it('refuses what is not a plan', () => {
    expect(readPlan(null)).toBeNull();
    expect(readPlan(new ArrayBuffer(8))).toBeNull();
    expect(readPlan(new ArrayBuffer(256))).toBeNull();
  });
});
