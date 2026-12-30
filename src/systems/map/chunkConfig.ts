/**
 * Chunk config resolution (split from ChunkManager.ts): turns a segment index
 * into SegmentData, from the reach manifest when it has the index, else from
 * the map's procedural / authored config. Pure; the pool lives in ChunkManager.
 */
import * as THREE from 'three';
import { FLOW_FORECAST_STATES } from '../../constants/game';
import { type MapManager, ensureTangentContinuity, resolveGameplayProfile } from './MapSystem';
import type { NormalizedSegment } from '../reach/ReachNormalizer';
import {
  applyForecastToSegmentParams,
  resolveForecastState,
  type ForecastSegmentParams,
} from './flowForecast';
import { type SegmentData, createSegmentData } from './chunkForecastApply';
import { resolveSetPiece, type SetPieceSource } from './setPiece';

/** A reach manifest segment as authored, for its set-piece. */
function reachSetPieceSource(seg: NormalizedSegment | undefined): SetPieceSource | null {
  if (!seg) return null;
  return {
    type: seg._forecastBase?.type ?? seg.type,
    biome: seg.biome,
    width: seg._forecastBase?.width ?? seg.width,
    // The normaliser reads an unauthored shake as 0.
    cameraShake: (seg._forecastBase?.cameraShake ?? seg.cameraShake) || undefined,
  };
}

/** What config resolution reads from the manager. */
export interface ChunkConfigSource {
  readonly reachSegments: NormalizedSegment[] | null;
  readonly forecastByIndex: Map<number, string>;
  readonly mapManager: MapManager;
  readonly proceduralBaseSeed?: number | undefined;
}

export function buildSegment(
source: ChunkConfigSource,
index: number,
previousSegment: SegmentData | null,
ensureContinuity = false
): SegmentData {
  const segments = source.reachSegments;
  const forecastState = resolveForecastState(source.forecastByIndex, index);

  if (segments && segments[index]) {
    return adaptReachSegment(segments[index], previousSegment, forecastState, segments, index);
  }

  return createSegmentData(
    index,
    previousSegment,
    forecastState,
    source.mapManager,
    ensureContinuity,
    source.proceduralBaseSeed,
  );
}

export function adaptReachSegment(
  seg: NormalizedSegment,
  previousSegment: SegmentData | null,
  forecastState: string = FLOW_FORECAST_STATES.NORMAL,
  segments: readonly NormalizedSegment[] = [seg],
  at = 0,
): SegmentData {
  const forecastBase: ForecastSegmentParams = seg._forecastBase ?? {
    type: seg.type === 'pond' ? 'normal' : seg.type,
    width: seg.width,
    waterWidth: seg.waterWidth,
    flowSpeed: seg.flowSpeed,
    particleCount: seg.particleCount,
    rockDensity: seg.rockDensity,
    cameraShake: seg.cameraShake,
    hasBridge: Boolean(seg.config?.hasBridge),
    washedOutGap: Boolean(seg.config?.washedOutGap),
  };

  const points =
    previousSegment?.points
      ? ensureTangentContinuity(
          previousSegment.points,
          seg.points.map((p) => p.clone()),
        )
      : seg.points.map((p) => p.clone());

  const applied = applyForecastToSegmentParams(forecastBase, forecastState);
  const tension = applied.type === 'pond' ? 0.1 : 0.5;
  const segmentPath = new THREE.CatmullRomCurve3(points, false, 'catmullrom', tension);

  return {
    ...seg,
    setPiece: resolveSetPiece((i) => reachSetPieceSource(segments[i]), at),
    points,
    segmentPath,
    gameplay: resolveGameplayProfile(seg),
    type: applied.type,
    width: applied.width,
    waterWidth: applied.waterWidth,
    flowSpeed: applied.flowSpeed,
    particleCount: applied.particleCount,
    rockDensity: applied.rockDensity,
    cameraShake: applied.cameraShake ?? 0,
    segmentState: applied.segmentState,
    washedOutGap: applied.washedOutGap,
    slipperinessAdd: applied.slipperinessAdd,
    surviveBonus: applied.surviveBonus,
    _forecastBase: forecastBase,
    config: {
      ...seg.config,
      washedOutGap: applied.washedOutGap,
    },
  };
}
