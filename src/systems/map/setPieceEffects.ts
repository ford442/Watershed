/**
 * setPieceEffects.ts — what a segment's set-piece looks and sounds like (#681).
 *
 * Presentation only, and pure: the rumble, shake, spray and audio a fall has, as a function of
 * the segment's `SetPiece`. The numbers are the ones the meander's first fall was tuned with;
 * another fall plays them scaled by its `intensity`. The player's comfort settings scale the
 * shake again where it is applied (useCameraShake).
 */
import type { CameraShakeDetail } from '../events/GameEvents';
import type { SetPiece } from './setPiece';

export type SegmentAudioPhase = 'meander' | 'approach' | 'waterfall' | 'splash' | 'pond' | 'rapids';

export function audioPhaseOf(piece: Readonly<SetPiece>): SegmentAudioPhase {
  if (piece.kind === 'slot') return 'rapids';
  if (piece.kind === 'none') return 'meander';
  return piece.kind;
}

/** The continuous tremor near a fall, at the speed carried. */
export function waterfallRumble(piece: Readonly<SetPiece>, speed: number): number {
  switch (piece.kind) {
    case 'approach':
      return (0.05 + Math.min(0.08, speed * 0.002)) * piece.intensity;
    case 'waterfall':
      return (0.16 + Math.min(0.16, speed * 0.004)) * piece.intensity;
    case 'splash':
      return 0.06 * piece.intensity;
    default:
      return 0;
  }
}

export interface FallEntry {
  shake: CameraShakeDetail;
  /** The post chain's speed punch, on the fall itself. */
  boost?: { intensity: number; duration: number };
}

/** The one-off on entering a segment by a fall, or null. */
export function fallEntry(piece: Readonly<SetPiece>, speed: number): FallEntry | null {
  switch (piece.kind) {
    case 'approach':
      return { shake: { intensity: 0.22 * piece.intensity, duration: 2.2, frequency: 14, angular: 0.012 } };
    case 'waterfall':
      return {
        shake: {
          intensity: (0.75 + Math.min(0.45, speed * 0.022)) * piece.intensity,
          duration: 2.8,
          frequency: 8,
          angular: 0.04,
        },
        boost: { intensity: 1.1, duration: 1.0 },
      };
    case 'splash':
      return { shake: { intensity: 0.28 * piece.intensity, duration: 1.4, frequency: 16, angular: 0.008 } };
    default:
      return null;
  }
}

/** Spray, rainbow and god-ray strength in the post chain (which clamps it to 1). */
export function waterfallFxIntensity(piece: Readonly<SetPiece>): number {
  switch (piece.kind) {
    case 'approach':
      return 0.45 * piece.intensity;
    case 'waterfall':
      return piece.intensity;
    case 'splash':
      return 0.55 * piece.intensity;
    default:
      return 0;
  }
}

/** How loud a Reach's positional transition roar is in this segment. */
export function transitionAudioBoost(piece: Readonly<SetPiece>): number {
  if (piece.kind === 'approach') return 0.75;
  if (piece.kind === 'waterfall') return 1;
  return piece.kind === 'none' ? 0.25 : 0.5;
}
