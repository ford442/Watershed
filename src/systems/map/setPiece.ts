/**
 * setPiece.ts — what a segment is as a set-piece, resolved from the level's data (#681).
 *
 * The presentation (shake, rumble, FOV, waterfall effects, slot light, audio) and the sim
 * (gravity, the launch shelf) read this, never a segment number: a map that authors a fall
 * gets a fall's treatment wherever it puts it. Resolved once per segment, from its own config
 * and its neighbours', when its `SegmentData` is built — the way its `GameplayProfile` is.
 * Read it for a mounted segment with `getSetPiece` (segmentFrames.ts).
 */
import type { LaunchShelfConfig } from './MapSystem.types';

/**
 * In order of precedence: a segment of `type: 'waterfall'`, the one before it, the one after
 * it, a narrow slot canyon, then the authored `pond` / `rapids` types.
 */
export type SetPieceKind = 'none' | 'approach' | 'waterfall' | 'splash' | 'slot' | 'pond' | 'rapids';

export interface SetPiece {
  readonly kind: SetPieceKind;
  /**
   * Strength of the presentation: 1 is a fall authored with `cameraShake` 0.5. The approach
   * and the splash carry their fall's; 0 where the segment is no set-piece.
   */
  readonly intensity: number;
  /** Gravity multiplier in force in the segment: 1 unless the level authors one. */
  readonly gravity: number;
  readonly launchShelf: LaunchShelfConfig | null;
}

/** What is read from a segment's config (`SegmentProgressionConfig` has all of it). */
export interface SetPieceSource {
  type: string;
  biome: string;
  width: number;
  cameraShake?: number | undefined;
  gravityMultiplier?: number | undefined;
  launchShelf?: LaunchShelfConfig | undefined;
}

/** What the sim reads where a level authors nothing. In SIM_FINGERPRINT. */
export const SET_PIECE_TUNING = { defaultGravity: 1 };

/** A segment that is nothing in particular, and what is read before one is mounted. */
export const NO_SET_PIECE: Readonly<SetPiece> = Object.freeze({
  kind: 'none',
  intensity: 0,
  gravity: SET_PIECE_TUNING.defaultGravity,
  launchShelf: null,
});

/** The `effects.cameraShake` of a fall that plays at intensity 1. */
const REFERENCE_SHAKE = 0.5;

/** A slot canyon no wider than this is lit as a slot. */
const SLOT_MAX_WIDTH = 26;

function kindOf(own: SetPieceSource, previous: SetPieceSource | null | undefined, next: SetPieceSource | null | undefined): SetPieceKind {
  if (own.type === 'waterfall') return 'waterfall';
  if (next?.type === 'waterfall') return 'approach';
  if (previous?.type === 'waterfall') return 'splash';
  if (own.biome === 'slotCanyon' && own.width <= SLOT_MAX_WIDTH) return 'slot';
  if (own.type === 'pond') return 'pond';
  if (own.type === 'rapids') return 'rapids';
  return 'none';
}

/** The square root keeps a 0.7 fall from shaking much harder than a 0.5 one. */
function intensityOfFall(cameraShake: number | undefined): number {
  return Math.sqrt(Math.max(0, cameraShake ?? REFERENCE_SHAKE) / REFERENCE_SHAKE);
}

/**
 * Segment `index`'s set-piece. `sourceAt` answers for it and its two neighbours, as authored:
 * a forecast that floods a segment does not change what it is.
 */
export function resolveSetPiece(
  sourceAt: (index: number) => SetPieceSource | null | undefined,
  index: number,
): Readonly<SetPiece> {
  const own = sourceAt(index);
  if (!own) return NO_SET_PIECE;
  const previous = sourceAt(index - 1);
  const next = sourceAt(index + 1);
  const kind = kindOf(own, previous, next);
  const authored = own.gravityMultiplier;
  const gravity = authored !== undefined && Number.isFinite(authored) ? authored : SET_PIECE_TUNING.defaultGravity;
  const launchShelf = own.launchShelf ?? null;

  let intensity = 0;
  if (kind === 'waterfall') intensity = intensityOfFall(own.cameraShake);
  else if (kind === 'approach') intensity = intensityOfFall(next?.cameraShake);
  else if (kind === 'splash') intensity = intensityOfFall(previous?.cameraShake);
  else if (kind !== 'none') intensity = 1;

  if (kind === 'none' && gravity === NO_SET_PIECE.gravity && !launchShelf) return NO_SET_PIECE;
  return Object.freeze({ kind, intensity, gravity, launchShelf });
}

/**
 * The gravity multiplier a segment-enter puts in force, for the page's event and the headless
 * run's alike. A segment the treadmill no longer holds (a teleport's skipped ones) is at 1.
 */
export function segmentGravity(segment: { readonly setPiece: Readonly<SetPiece> } | undefined): number {
  return segment?.setPiece.gravity ?? SET_PIECE_TUNING.defaultGravity;
}
