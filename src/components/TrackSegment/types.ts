import type { LevelPhysicsPlan } from '../../physics/levelWorld/planFormat';
import type { SegmentObstacle } from '../../systems/lessons/lessonTypes';
import type { SegmentPhysicsInput } from '../../physics/levelWorld/planInput';
import type { MutableRefObject, RefObject } from 'react';
import type * as THREE from 'three';
import type { BiomeId } from '../../configs/biomes';
import type { TrackBiomeProfile, TreeSpeciesId } from '../../configs/TrackBiomes';
import type { FlowForecastState } from '../../constants/game';
import type { DecorationPlacement } from '../../systems/map/MapSystem';
import type { SegmentPlacementInput } from '../../terrain/placement/inputs';
import type { ChannelProfileSample, ChannelShape } from '../../terrain/types';

/** Segment kind used by TrackSegment geometry and placement. */
export type SegmentKind = 'normal' | 'waterfall' | 'splash' | 'pond' | 'rapids';

/** Rock archetype used by obstacle / decoration payloads. */
export type RockTypeId = 'boulder' | 'slab' | 'column';

/** Wildflower variant ids from placement helpers. */
export type FlowerVariantId = 'bloom' | 'spike' | 'daisy' | 'bell';

// Plain-data channel profile types live with the worker-safe terrain mirror
// (#503 E): terrain/ must not import components/.
export type { ChannelProfileSample, ChannelShape };

/** Base transform bag shared by most decoration instances. */
export interface PlacementTransform {
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
}

/** Mist instances may carry a column/floor variant for shader selection. */
export interface MistPlacement extends PlacementTransform {
  type?: 'floor' | 'column' | string;
}

export interface TreePlacement extends PlacementTransform {
  species?: TreeSpeciesId;
  speciesIndex?: number;
}

export interface FlowerPlacement extends PlacementTransform {
  variant: FlowerVariantId;
  variantIndex: number;
  colorIndex: number;
  hueJitter: number;
  lightnessJitter: number;
}

export interface RockPlacement extends PlacementTransform {
  rockType: RockTypeId;
  color: string;
  crumbling?: boolean;
  segmentId?: number;
  pillarIndex?: number;
}

export interface SandBarPlacement {
  center: THREE.Vector3;
  tangent: THREE.Vector3;
  binormal: THREE.Vector3;
  width: number;
  length: number;
}

/**
 * Full decoration bag returned by usePlacementData.
 * Keys must stay defined (even as empty arrays) to avoid runtime ReferenceErrors.
 */
export interface PlacementData {
  rocks: RockPlacement[];
  scatterRocks: RockPlacement[];
  trees: TreePlacement[];
  cactus: PlacementTransform[];
  desertSage: PlacementTransform[];
  grass: PlacementTransform[];
  canyonGrass: PlacementTransform[];
  wildflowers: FlowerPlacement[];
  reeds: PlacementTransform[];
  driftwood: PlacementTransform[];
  leaves: PlacementTransform[];
  floatingLeaves: PlacementTransform[];
  fireflies: PlacementTransform[];
  birds: PlacementTransform[];
  bats: PlacementTransform[];
  fish: PlacementTransform[];
  pebbles: PlacementTransform[];
  sandBars: SandBarPlacement[];
  mist: MistPlacement[];
  waterLilies: PlacementTransform[];
  sunShafts: PlacementTransform[];
  ferns: PlacementTransform[];
  rapids: PlacementTransform[];
  dragonflies: PlacementTransform[];
  pinecones: PlacementTransform[];
  mushrooms: PlacementTransform[];
  rimTrees: TreePlacement[];
  rockFoam: PlacementTransform[];
  canyonDust: PlacementTransform[];
  icicles: PlacementTransform[];
  iceSheets: PlacementTransform[];
}

export interface PlungeImpactPlacement {
  position: THREE.Vector3;
  intensity: number;
  width: number;
}

export interface TrackSegmentGeometries {
  /** Where the meshes were built: here, or on the sim worker (#487 B). */
  source: 'main' | 'worker';
  /** The segment's packed placements (`terrain/placement.ts`); null until built. */
  placements: ArrayBuffer | null;
  canyonGeometry: THREE.BufferGeometry | null;
  /** The segment's bodies (physics/levelWorld): published for the level world, drawn by LevelBodies. */
  physicsPlan: LevelPhysicsPlan | null;
  wallShellGeometry: THREE.BufferGeometry | null;
  waterGeometry: THREE.BufferGeometry | null;
  waterfallPos: THREE.Vector3 | null;
  plungeImpactPlacement: PlungeImpactPlacement | null;
}

/**
 * Config bag forwarded from ChunkManager / map JSON into placement.
 * Density fields may also arrive via segment spread; placement prefers config then profile.
 */
export interface TrackSegmentConfig {
  decorations?: Record<string, number | DecorationPlacement[]> | undefined;
  launchShelf?: {
    rockRef: { localX: number; localZ: number; scale: number };
  } | undefined;
  /** Skip floor trimesh collider (air corridor / broken trestle gap). */
  openFloor?: boolean;
  /** Forecast-driven washed-out bridge / catwalk gap. */
  washedOutGap?: boolean;
  /** Authored bridge/trestle present on this segment. */
  hasBridge?: boolean;
  /** Fixed obstacles lying across the channel (level format 1.1). */
  obstacles?: SegmentObstacle[] | undefined;
  /** Optional vortex drain field. */
  vortex?: {
    centerT?: number;
    lateralOffset?: number;
    radius: number;
    eyeRadius: number;
    pullStrength: number;
    spinStrength: number;
    downwardForce: number;
  } | undefined;
  lodQuality?: 'low' | 'medium' | 'high' | 'ultra' | string | undefined;
  particleCount?: number | undefined;
  rockDensity?: 'low' | 'medium' | 'high' | undefined;
  treeDensity?: number | undefined;
}

export interface UseGeometriesParams {
  active: boolean;
  segmentPath: THREE.CatmullRomCurve3 | null | undefined;
  segmentId: number;
  type: SegmentKind | string;
  channelProfile: readonly ChannelProfileSample[];
  biomeProfile: TrackBiomeProfile;
  isSlotCanyon: boolean;
  /** What placement reads beyond the geometry; the placements ride with the meshes (#487 D). */
  placementInput?: SegmentPlacementInput | null;
  /** What the physics plan reads beyond the geometry (#657); null builds none. */
  physicsInput?: SegmentPhysicsInput | null;
  canyonWidth: number;
  waterWidth: number;
  biome: BiomeId | string;
  /** Appended by the treadmill ahead of the player: build on the sim worker when one is live (#487 B). */
  buildAhead?: boolean;
}

/** Biome profile as seen by placement (optional treeDensity override from older maps). */
export type PlacementBiomeProfile = TrackBiomeProfile & {
  treeDensity?: number;
};

export type SegmentState = FlowForecastState | string;

export interface TrackSegmentProps {
  segmentId?: number;
  type?: SegmentKind | string;
  segmentPath?: THREE.CatmullRomCurve3 | null | undefined;
  width?: number;
  waterWidth?: number | undefined;
  active?: boolean;
  rockMaterial?: THREE.Material | null;
  /** The canyon floor's segment-relative variant of the rock surface; falls back to `rockMaterial`. */
  floorMaterial?: THREE.Material | null;
  biome?: BiomeId | string;
  waterMaterial?: THREE.Material | null;
  flowSpeed?: number;
  config?: TrackSegmentConfig;
  showDebug?: boolean;
  waterLevel?: number;
  segmentState?: SegmentState;
  /** Authored surface slipperiness 0–1 (+ forecast slipperinessAdd). Drives Rapier contact friction. */
  slipperiness?: number;
  particleCount?: number;
  particleDensity?: number;
  raftRef?: RefObject<{
    translation: () => { x: number; y: number; z: number };
    linvel?: () => { x: number; y: number; z: number };
  } | null> | null | undefined;
  isNight?: boolean;
  flowMap?: THREE.Texture | null;
  verticalBias?: number | undefined;
  weatherWetnessRef?: MutableRefObject<number> | null;
  /** Spread from SegmentData: appended ahead by the treadmill, so its meshes may build on the sim worker (#487 B). */
  buildAhead?: boolean;
  /** Spread from SegmentData — accepted but not required by the component API. */
  treeDensity?: number;
  rockDensity?: 'low' | 'medium' | 'high' | string;
  rockNormalMap?: THREE.Texture | null;
  points?: THREE.Vector3[];
  cameraShake?: number;
  wallProfile?: TrackBiomeProfile;
  forwardMomentum?: number | undefined;
  meanderStrength?: number | undefined;
  gravityMultiplier?: number | undefined;
  spawns?: unknown;
  id?: number;
}

export interface TrackSegmentMeshesProps {
  segmentId: number;
  type: SegmentKind | string;
  segmentPath: THREE.CatmullRomCurve3 | null | undefined;
  pathLength: number;
  canyonWidth: number;
  waterWidth: number;
  active: boolean;
  rockMaterial: THREE.Material;
  floorMaterial?: THREE.Material | null | undefined;
  biome: BiomeId | string;
  waterMaterial?: THREE.Material | null | undefined;
  flowSpeed: number;
  config?: TrackSegmentConfig;
  showDebug?: boolean;
  placementData: PlacementData;
  canyonGeometry: THREE.BufferGeometry;
  physicsPlan: LevelPhysicsPlan | null;
  wallShellGeometry: THREE.BufferGeometry;
  waterGeometry: THREE.BufferGeometry;
  waterfallPos: THREE.Vector3 | null;
  plungeImpactPlacement: PlungeImpactPlacement | null;
  isSlotCanyon: boolean;
  waterLevel: number;
  segmentState: SegmentState;
  /** Authored surface slipperiness 0–1 (+ forecast slipperinessAdd). Drives Rapier contact friction. */
  slipperiness?: number;
  particleCount?: number | undefined;
  particleDensity?: number | undefined;
  raftRef?: TrackSegmentProps['raftRef'] | undefined;
  isNight?: boolean;
  flowMap?: THREE.Texture | null | undefined;
  verticalBias?: number;
  weatherWetnessRef?: MutableRefObject<number> | null | undefined;
}
