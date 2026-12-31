/**
 * MapSystem type contracts — JSON level format, chunk shapes, progression config.
 *
 * Extracted from MapSystem.ts (issue #313) so map/registry PRs can touch types
 * without churning manager implementations. Re-exported from MapSystem.ts.
 */

import * as THREE from 'three';
import type { RapierRigidBody } from '../../physics/rapierModule';
import type { BiomeId } from '../../configs/biomes';
import type { GameplayProfileOverride } from '../gameplay/gameplayProfile';
import type { HazardConfig } from '../hazards/hazardTypes';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import type { LessonDefinition, SegmentObstacle } from '../lessons/lessonTypes';

// =============================================================================
// JSON LEVEL FORMAT INTERFACES
// =============================================================================

export interface LevelMetadata {
  name: string;
  author: string;
  description?: string;
  difficulty: 'beginner' | 'intermediate' | 'expert' | 'custom';
  estimatedDuration: number;
  version: string;
  tags?: string[];
}

export interface LevelWorld {
  track: {
    waypoints: number[][];
    segmentLength: number;
    totalSegments: number;
    width?: number;
    wallHeight?: number;
  };
  biome: {
    baseType: string;
    sky: { color: string; cloudDensity?: number; cloudColor?: string };
    fog: { color: string; near: number; far: number; density?: number };
    lighting: {
      sunIntensity: number;
      sunAngle: number;
      sunColor?: string;
      ambientIntensity?: number;
      hemiSkyColor?: string;
      hemiGroundColor?: string;
    };
    water: { tint: string; flowSpeed: number; opacity?: number; surfaceRoughness?: number };
  };
}

export interface DecorationPlacement {
  localX: number;
  localZ: number;
  scale?: number;
  rotation?: number;
  rockType?: 'boulder' | 'slab' | 'column';
  /**
   * Height and normal from the segment's terrain tile (default `true`, #487 D).
   * `false` keeps the legacy guessed height and binormal frame — for a
   * set-piece whose collider height is tuned, like the seg-14 launch slab.
   */
  snap?: boolean;
}

/**
 * Vertical out-of-bounds envelope for a segment, **relative to the segment's
 * own centreline** — never absolute world y. The treadmill descends tens of
 * metres per segment and `?seed=` moves every segment, so an absolute value is
 * wrong a few segments in (see `segmentFrames.ts`).
 *
 * - `yMin` — metres relative to the segment's *lowest* centreline point
 *   (negative = below it). Falling under this is a wipeout.
 * - `yMax` — metres relative to the segment's *highest* centreline point.
 * - `respawnAt` — segment index whose spawn point (path start) the player
 *   returns to on an OOB here; omit to use the checkpoint table.
 *
 * Segments without one fall back to the runner's global `POSITION_SANE`
 * margins, anchored to the centreline the same way.
 */
export interface SafeZoneConfig {
  yMin: number;
  yMax: number;
  respawnAt?: number;
}

/** Authored vortex drain field for hydro / pond set-pieces. */
export interface VortexConfig {
  /** Path parameter 0–1 along the segment curve (default 0.5). */
  centerT?: number;
  /** Lateral offset from centerline in meters. */
  lateralOffset?: number;
  radius: number;
  eyeRadius: number;
  pullStrength: number;
  spinStrength: number;
  downwardForce: number;
}

export interface LevelSegment {
  index: number;
  name?: string;
  type?: 'normal' | 'waterfall' | 'pond' | 'splash' | 'rapids';
  biomeOverride?: string;
  difficulty: number;
  width?: number;
  waterWidth?: number;
  lengthMultiplier?: number;
  meanderStrength?: number;
  verticalBias?: number;
  /** Drop per metre of river, 0–1 (the sine of the pitch). Wins over `verticalBias`. */
  grade?: number;
  forwardMomentum?: number;
  decorations?: Record<string, number | DecorationPlacement[]>;
  physics?: {
    gravityMultiplier?: number;
    waterFlowIntensity?: number;
    friction?: number;
    restitution?: number;
  };
  safeZone?: SafeZoneConfig;
  effects?: {
    particleCount?: number;
    cameraShake?: number;
    fogDensity?: number;
    transitionDuration?: number;
  };
  launchShelf?: LaunchShelfConfig;
  journeyComplete?: boolean;
  /**
   * Force a vehicle swap when the player enters this segment
   * (e.g. raft at delta entry).
   */
  forceVehicle?: VehicleKind;
  slipperiness?: number;
  /** Gameplay overrides for this segment (see `SegmentProgressionConfig.gameplay`). */
  gameplay?: GameplayProfileOverride;
  treeDensity?: number;
  rockDensity?: 'low' | 'medium' | 'high';
  /**
   * When true, TrackSegment skips the floor trimesh collider so the player
   * flies an air corridor (gap / broken trestle set-pieces).
   */
  openFloor?: boolean;
  /** Authored bridge/trestle — WashedOut forecast can force a gap. */
  hasBridge?: boolean;
  /** Optional vortex drain field (Hydro-Dam chamber / throat). */
  vortex?: VortexConfig;
  /**
   * The SWE window's downstream edge follows the map's `tide` on this segment
   * (#624 B): the estuary's level, routingDownstreamStage at the run's hour.
   */
  tidal?: boolean;
  /**
   * An authored carry around this segment (#624 A): approaching it cues the
   * portage, accepting it walks the raft along the bank on a fixed path at a
   * known time cost (vehicles/vehicleMode.ts).
   */
  portage?: PortageConfig;
  /** Fixed obstacles lying across the channel (level format 1.1). */
  obstacles?: SegmentObstacle[];
}

/** A portage span on one segment (#624 A). */
export interface PortageConfig {
  /** Carry starts at this fraction of the segment (0–1). */
  startT: number;
  /** And ends at this fraction of the segment (0–1, > startT). */
  endT: number;
  /** Seconds the carry costs, whatever the span's length. */
  seconds: number;
  /** Which bank the path runs on (−1 left, +1 right). */
  side?: -1 | 1;
}

/**
 * The map's tide at its mouth (#624 B): a cosine stage `amplitude` m about the
 * still water, high water at `phaseHour`, every `periodHours`. Segments flagged
 * `tidal` hold the SWE window's downstream edge at it.
 */
export interface LevelTide {
  amplitude: number;
  periodHours: number;
  phaseHour: number;
}

export interface LevelSpawns {
  start: {
    position: number[];
    rotation?: number[];
    velocity?: number[];
  };
  checkpoints?: Array<{
    segment: number;
    position: number[];
    radius?: number;
  }>;
}

export interface HydroEventConfig {
  id: string;
  kind: 'inflowPulse' | 'vortex' | 'braid' | 'roughness' | 'surge';
  segmentIndex: number;
  hours?: number[];
  centerT?: number;
  lateralOffset?: number;
  radius?: number;
  strength?: number;
}

export interface LevelData {
  metadata: LevelMetadata;
  world: LevelWorld;
  segments: LevelSegment[];
  spawns: LevelSpawns;
  hydroEvents?: HydroEventConfig[];
  /** Set-piece hazards that read the water (#522; systems/hazards/hazardTypes.ts). */
  hazards?: HazardConfig[];
  /** The estuary's tide (#624 B); absent = no tide anywhere on the map. */
  tide?: LevelTide;
  /** Taught beats (level format 1.1; systems/lessons). */
  lessons?: LessonDefinition[];
  decorationPools?: Record<string, string[]>;
}

// =============================================================================
// CORE INTERFACES
// =============================================================================

export interface BaseMapChunk {
  /** Unique chunk identifier */
  id: string;
  /** Chunk sequence number (0 = start) */
  index: number;
  /** World-space center position */
  position: THREE.Vector3;
  /** Bezier/Catmull-Rom path points for river flow */
  pathPoints: THREE.Vector3[];
  /** Path curve (computed from pathPoints) */
  curve?: THREE.CatmullRomCurve3;
  /** Chunk length along Z axis */
  length: number;
  /** Canonical biome identifier */
  biome: BiomeId;
  /** Flow speed multiplier (1.0 = normal) */
  flowSpeed: number;
  /** Water surface Y level */
  waterLevel: number;
  /** River width at water surface */
  waterWidth: number;
  /** Total canyon width (including banks) */
  canyonWidth: number;
  /** Pre-calculated spawn data for objects */
  spawns: SpawnData[];
  /** Authored decoration / launch-shelf / gap config passed through to TrackSegment */
  config?: {
    decorations?: Record<string, number | DecorationPlacement[]> | undefined;
    launchShelf?: LaunchShelfConfig | undefined;
    openFloor?: boolean | undefined;
    hasBridge?: boolean | undefined;
    obstacles?: SegmentObstacle[] | undefined;
    vortex?: VortexConfig | undefined;
  } | undefined;
  /** Reference to physics collider */
  collider?: RapierRigidBody;
  /** Is this chunk currently visible/active */
  active: boolean;
}

export interface SpawnData {
  /** Object type identifier */
  type: string;
  /** Spawn position */
  position: THREE.Vector3;
  /** Spawn rotation */
  rotation: THREE.Euler;
  /** Spawn scale */
  scale: THREE.Vector3;
  /** Additional type-specific data */
  meta?: Record<string, unknown>;
}

export interface MapConfig {
  /** Number of chunks to keep ahead of player */
  chunksAhead: number;
  /** Number of chunks to keep behind player */
  chunksBehind: number;
  /** Base chunk length in meters */
  chunkLength: number;
  /** River width at water level */
  waterWidth: number;
  /** Total canyon width */
  canyonWidth: number;
  /** Default flow speed */
  baseFlowSpeed: number;
  /** Maximum slope angle (degrees) */
  maxSlope: number;
  /** Seed for reproducible generation */
  seed: number;
  /** The level ends where its segments do, and may be given more (`MapDefinition.openEnded`). */
  openEnded?: boolean;
  /** Metres the river's first point lies under the player spawn's usual one (`MapDefinition.launchDrop`). */
  launchDrop?: number;
}

// =============================================================================
// SEGMENT PROGRESSION CONFIG
// =============================================================================

/**
 * Per-segment configuration consumed by TrackManager to drive treadmill generation.
 * This is intentionally separate from BaseMapChunk: it is a lightweight config
 * object that describes HOW a segment should be built, not the built geometry.
 */
export interface LaunchShelfConfig {
  /** Reference to the authored rock that acts as the launch shelf.
   *  The trigger zone is derived from this rock's local placement. */
  rockRef: {
    localX: number;
    localZ: number;
    scale: number;
  };
  /** Trigger box half-extents in meters. */
  triggerHalfWidth: number;
  triggerHalfLength: number;
  triggerHeight: number;
  /** Distance downstream from the rock center to the trigger plane. */
  triggerDownstreamOffset: number;
  /** Vertical offset of the trigger center above the path surface. */
  triggerYOffset: number;
  /**
   * Place the box as before #681: a fixed fall tangent from the segment's start over a
   * nominal 100 m, launching straight down -Z. The Meander's was tuned that way.
   */
  legacyFrame?: boolean;
}

export interface SegmentProgressionConfig {
  biome: BiomeId;
  type: 'normal' | 'waterfall' | 'splash' | 'pond' | 'rapids';
  width: number;
  waterWidth: number;
  meanderStrength: number;
  verticalBias: number;
  /**
   * The pitch the segment settles to, as drop per metre of river (0 level, 0.5 thirty degrees down),
   * whatever pitch the last one left (`verticalBias` bends that one). Ignored on a waterfall.
   */
  grade?: number | undefined;
  flowSpeed: number;
  treeDensity: number;
  rockDensity: 'low' | 'medium' | 'high';
  forwardMomentum?: number | undefined;
  particleCount?: number | undefined;
  cameraShake?: number | undefined;
  /** Per-segment gravity scale applied to the Rapier world (1.0 = normal). */
  gravityMultiplier?: number | undefined;
  /** When true, entering this segment triggers the journey-complete sequence. */
  journeyComplete?: boolean | undefined;
  /** Force vehicle swap on segment entry (delta raft launch, etc.). */
  forceVehicle?: VehicleKind | undefined;
  /** Authored decoration positions (array) or procedural density counts (number). */
  decorations?: Record<string, number | DecorationPlacement[]> | undefined;
  /** Optional launch-shelf gameplay trigger for waterfall set-pieces. */
  launchShelf?: LaunchShelfConfig | undefined;
  /**
   * When true, the segment is an air corridor — no floor trimesh collider.
   * Pair with a splash/pond landing segment for a playable gap jump.
   */
  openFloor?: boolean | undefined;
  /** Authored bridge/trestle — WashedOut forecast can force a gap. */
  hasBridge?: boolean | undefined;
  /** Fixed obstacles lying across the channel (level format 1.1). */
  obstacles?: SegmentObstacle[] | undefined;
  /** Optional vortex drain field (Hydro-Dam chamber / throat). */
  vortex?: VortexConfig | undefined;
  /** Authored segment-relative OOB envelope; overrides the global `POSITION_SANE` margins. */
  safeZone?: SafeZoneConfig | undefined;
  /**
   * Surface slipperiness 0–1. 0 = normal grip, 1 = frictionless ice.
   *
   * Consumed by systems/survival/surfaceFriction.ts, which sets Rapier contact
   * friction on the segment collision mesh, so wall and floor impacts feel
   * slippery. Water-borne drag is the SWE field's (WaterForceSystem) and does not
   * read it — never add a second, fluid-side scaler.
   */
  slipperiness?: number | undefined;
  /**
   * Per-segment gameplay overrides (flow cap, surface, cold, wind drying) laid
   * over the biome's `BIOME_GAMEPLAY_PROFILES` row by `resolveGameplayProfile`
   * (#521 B). The biome palette is visual only and never feeds these.
   */
  gameplay?: GameplayProfileOverride | undefined;
}

/**
 * A single entry in a segment-progression override table.
 * Ranges are inclusive on both ends. If `indexTo` is omitted, the entry
 * matches all indices >= indexFrom (open-ended catch-all).
 * getChunkConfig uses "first match wins" — place more-specific ranges before
 * broader ones in the array.
 */
export interface SegmentRange {
  indexFrom: number;
  indexTo?: number;
  config: Partial<SegmentProgressionConfig>;
}

// =============================================================================
// MAP MANAGER INTERFACE
// =============================================================================

export interface MapManager {
  /** Current active chunks */
  chunks: BaseMapChunk[];
  /** Current player chunk index */
  currentChunkIndex: number;
  /** Get chunk at world position */
  getChunkAtPosition(position: THREE.Vector3): BaseMapChunk | null;
  /** Generate new chunk ahead */
  generateChunk(index: number): BaseMapChunk;
  /** Update chunk treadmill based on player position */
  update(playerPosition: THREE.Vector3): void;
  /** Get flow direction at position */
  getFlowAtPosition(position: THREE.Vector3): THREE.Vector3;
  /**
   * Return the lightweight progression config for a given segment index.
   * TrackManager uses this instead of inline getProgressionConfig() to determine
   * biome, type, width, meander, etc. for each generated segment.
   */
  getChunkConfig(index: number): SegmentProgressionConfig;
  /**
   * Whether the river has a segment `index` yet; absent = always. On an open-ended level the
   * treadmill waits here for a channel to be chosen (#684).
   */
  hasChunk?(index: number): boolean;
  /** Metres segment 0 starts lower than `INITIAL_TREADMILL_POINTS`; absent = 0. */
  readonly launchDrop?: number;
}
