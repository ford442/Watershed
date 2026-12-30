/**
 * setPiece.ts — which set-piece a segment is in, read from the map's own data.
 *
 * Everything that treats a waterfall, its approach, its landing pool, a slot
 * canyon, a pond or rapids differently asks here, by segment index. Nothing asks
 * "is it segment 14?": that was right for one map, started from its own first
 * segment, and wrong everywhere else (`scripts/check-segment-literals.mjs`).
 *
 * The live treadmill's answer is `ChunkManager.setPieceAt` / `liveSetPieceAt`,
 * which resolves a continuation or a handed-off map by global index. Pure: no
 * React or three, so the headless run reads the same thing as the page.
 */
import type { SegmentProgressionConfig } from './MapSystem.types';
import { VEHICLE_TUNING } from '../../constants/vehicleTuning';

export type SetPieceKind = 'approach' | 'waterfall' | 'splash' | 'slot' | 'pond' | 'rapids' | 'none';

export interface SetPiece {
  readonly kind: SetPieceKind;
  /** How much of a waterfall the picture and sound give it (bloom, god rays, roar): 1 on the fall, less either side, 0 elsewhere. */
  readonly intensity: number;
  /** The fall's shake (its authored `effects.cameraShake`, plus the forecast's), which scales its rumble; 0 away from a fall. */
  readonly cameraShake: number;
}

/** What the description reads of a segment's resolved config. */
export type SetPieceConfig = Pick<SegmentProgressionConfig, 'biome' | 'width' | 'rockDensity' | 'cameraShake'> & {
  /** `SegmentProgressionConfig.type`; a reach manifest's is any string. */
  type?: string | undefined;
};

/** A segment's config by (global) index, and what the flow forecast adds to its shake. */
export interface SetPieceSource {
  configAt(index: number): SetPieceConfig;
  shakeAddAt?(index: number): number;
}

/** The `cameraShake` that rumbles at strength 1: what a fall that authors none gets (the Meander's authors it). */
export const SHAKE_REFERENCE = 0.5;

/** A slot canyon segment is one of the slot biome no wider than this (m). */
const SLOT_MAX_WIDTH = 30;

const INTENSITY: Readonly<Record<SetPieceKind, number>> = {
  approach: 0.45,
  waterfall: 1,
  splash: 0.55,
  slot: 0,
  pond: 0,
  rapids: 0,
  none: 0,
};

/** Away from any set-piece (also what a reader gets with no treadmill up). */
export const NO_SET_PIECE: SetPiece = Object.freeze({ kind: 'none', intensity: 0, cameraShake: 0 });

function piece(kind: SetPieceKind, cameraShake = 0): SetPiece {
  return { kind, intensity: INTENSITY[kind], cameraShake };
}

function fallShake(source: SetPieceSource, index: number, config: SetPieceConfig): number {
  return (config.cameraShake ?? SHAKE_REFERENCE) + (source.shakeAddAt?.(index) ?? 0);
}

/**
 * The set-piece segment `index` is in. A fall is a `type: 'waterfall'` segment;
 * the segment after it is its splash, the one before its approach (a pool
 * between two falls is a splash: you have just landed). Failing those: a slot
 * (the biome, narrow), a pond (its type), rapids (its type, or rock-choked).
 */
export function setPieceAt(source: SetPieceSource, index: number): SetPiece {
  const config = source.configAt(index);
  if (config.type === 'waterfall') return piece('waterfall', fallShake(source, index, config));
  const upstream = source.configAt(index - 1);
  if (upstream.type === 'waterfall') return piece('splash', fallShake(source, index - 1, upstream));
  const downstream = source.configAt(index + 1);
  if (downstream.type === 'waterfall') return piece('approach', fallShake(source, index + 1, downstream));
  if (config.biome === 'slotCanyon' && config.width <= SLOT_MAX_WIDTH) return piece('slot');
  if (config.type === 'pond') return piece('pond');
  if (config.type === 'rapids' || config.rockDensity === 'high') return piece('rapids');
  return NO_SET_PIECE;
}

/**
 * The waterfall gravity multiplier on entering a segment, or null to leave it as
 * it is: the segment's authored `physics.gravityMultiplier`, else a fall pulls
 * harder and its splash pool hands gravity back.
 */
export function setPieceGravity(kind: SetPieceKind, authored: number | undefined): number | null {
  if (authored !== undefined) return authored;
  if (kind === 'waterfall') return VEHICLE_TUNING.setPiece.waterfallGravity;
  if (kind === 'splash') return VEHICLE_TUNING.setPiece.splashGravity;
  return null;
}
