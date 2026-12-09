/**
 * Reach manifest / stream result shapes (split from ReachStreamer.ts).
 */
import type { WeatherType } from '../../constants/weather';
import type { LevelSegment, LevelSpawns, LevelWorld } from '../map/MapSystem.types';

export interface AssetRef {
  id: string;
  url: string;
  type?: string;
  category?: string;
  format?: 'png' | 'raw' | 'json';
}

export interface ReachRequiredAssets {
  textures: AssetRef[];
  models: AssetRef[];
  audio: AssetRef[];
  shaders: AssetRef[];
  flowMaps?: AssetRef[];
  noiseTextures?: AssetRef[];
}

export interface ReachTransition {
  segmentIndex: number;
  type: 'waterfall' | 'slotCanyon' | 'splash';
  durationSeconds: number;
  /** Optional next reach for multi-Reach seamless handoff. */
  nextReachId?: string;
}

/** A reach segment: a level segment plus the runtime gap flag a forecast may set. */
export interface ReachSegment extends LevelSegment {
  washedOutGap?: boolean;
}

export interface ReachManifest {
  reachId: string;
  metadata: {
    name: string;
    author: string;
    description?: string;
    difficulty: 'beginner' | 'intermediate' | 'expert' | 'custom';
    estimatedDuration: number;
    version: string;
    tags?: string[];
  };
  world: LevelWorld;
  segments: ReachSegment[];
  spawns: LevelSpawns;
  requiredAssets: ReachRequiredAssets;
  transition: ReachTransition;
  decorationPools?: Record<string, string[]>;
  weather?: { type: WeatherType; intensity: number };
}

export interface StreamResult {
  manifest: ReachManifest;
  loaded: {
    textures: number;
    noiseTextures: number;
    models: number;
    audio: number;
    shaders: number;
    flowMaps: number;
  };
  errors: string[];
}
