/**
 * planInput.ts — what a physics plan reads beyond the segment's geometry (#657 A).
 *
 * Plain data, resolved from a treadmill segment by one function, so the page
 * (TrackSegment), a headless run (segmentWorld) and the tests cannot derive it
 * differently. It rides to the sim worker inside the segment's mesh spec, as
 * the placement input does.
 */
import type { TrackBiomeProfile } from '../../configs/TrackBiomes';
import type { SegmentObstacle } from '../../systems/lessons/lessonTypes';
import { trestleWashout } from '../../systems/lumber/trestleSpan';
import { resolveSegmentFriction, resolveSegmentRestitution } from '../../systems/survival/surfaceFriction';
import type { HydroEvent } from '../../systems/water/hydroEvents';
import type { SlotDecorInput } from '../../terrain/slotDecor';

export interface SegmentPhysicsInput {
  /** No floor trimesh: an air corridor or a washed-out gap. */
  openFloor: boolean;
  floorFriction: number;
  floorRestitution: number;
  /** The channel rocks / logs (`planObstacles`). */
  obstacles: { count: number; dense: boolean; logFirst: boolean; waterfall: boolean; waterWidth: number; canyonWidth: number };
  /** Trestle washout at the launch hour, 0–1; null without a trestle. */
  trestleWashout: number | null;
  /** The slot canyon's boulder layout; null elsewhere. */
  slotDecor: SlotDecorInput | null;
  /** The map's authored obstacles (`segments[].obstacles`). */
  authored?: readonly SegmentObstacle[] | undefined;
}

/** The fields of a treadmill segment (or of TrackSegment's props) the plan reads. */
export interface PhysicsInputSource {
  segmentId: number;
  type?: string | undefined;
  flowSpeed?: number | undefined;
  rockDensity?: string | undefined;
  /** As the segment states them, before any biome default. */
  width?: number | undefined;
  waterWidth?: number | undefined;
  segmentState?: string | undefined;
  /** The map config's slipperiness plus the forecast's. */
  slipperiness: number;
  openFloor: boolean;
  washedOutGap: boolean;
  hasBridge: boolean;
  biomeProfile: TrackBiomeProfile;
  /** The map config's authored obstacles. */
  obstacles?: readonly SegmentObstacle[] | undefined;
}

/** The slot canyon's decoration numbers, from its biome row. */
export function slotDecorInputFor(segmentId: number, profile: TrackBiomeProfile): SlotDecorInput {
  return {
    trackWidth: profile.canyonWidth,
    wallHeight: profile.wallHeight,
    wallTightness: profile.wallTightness,
    rockDensityBias: profile.decorationBias?.rocks ?? 1.0,
    seed: segmentId * 137,
  };
}

export function segmentPhysicsInput(source: PhysicsInputSource, hydro: { events: readonly HydroEvent[]; hour: number }): SegmentPhysicsInput {
  const { biomeProfile, segmentId, slipperiness, type } = source;
  const segmentState = source.segmentState ?? 'Normal';
  const waterfall = type === 'waterfall';
  const dense = source.rockDensity === 'high' || (source.flowSpeed ?? 0) >= 1.25 || waterfall;
  const pool = type === 'pond' || type === 'splash';
  return {
    openFloor: source.openFloor || source.washedOutGap,
    floorFriction: resolveSegmentFriction({ baseFriction: biomeProfile.wallFriction, slipperiness, segmentState }),
    floorRestitution: resolveSegmentRestitution(biomeProfile.id === 'slotCanyon' ? 0.02 : 0.1, slipperiness),
    obstacles: {
      count: dense ? 3 : pool ? 1 : 2,
      dense,
      logFirst: pool,
      waterfall,
      waterWidth: source.waterWidth ?? 12,
      canyonWidth: source.width ?? 35,
    },
    trestleWashout:
      biomeProfile.id === 'lumberFlume' && source.hasBridge
        ? trestleWashout({
            segmentState,
            washedOutGap: source.washedOutGap,
            events: hydro.events,
            segmentIndex: segmentId,
            hour: hydro.hour,
          })
        : null,
    slotDecor: biomeProfile.id === 'slotCanyon' ? slotDecorInputFor(segmentId, biomeProfile) : null,
    authored: source.obstacles,
  };
}
