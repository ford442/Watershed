/**
 * How a set-piece reads to the eye: the camera rumble while on it and the shake
 * on entering it. Both scale with the fall's authored `cameraShake`; the camera
 * multiplies them by the comfort setting like every other shake.
 */
import { SHAKE_REFERENCE, type SetPiece } from '../systems/map/setPiece';

interface SetPieceShake {
  intensity: number;
  duration: number;
  frequency: number;
  angular: number;
}

/** 1 at the Meander fall's authored shake. */
const shakeScale = (piece: SetPiece): number => piece.cameraShake / SHAKE_REFERENCE;

export function setPieceRumble(piece: SetPiece, speed: number): number {
  switch (piece.kind) {
    case 'approach':
      return (0.05 + Math.min(0.08, speed * 0.002)) * shakeScale(piece);
    case 'waterfall':
      return (0.16 + Math.min(0.16, speed * 0.004)) * shakeScale(piece);
    case 'splash':
      return 0.06 * shakeScale(piece);
    default:
      return 0;
  }
}

export function setPieceEntryShake(piece: SetPiece, speed: number): SetPieceShake | null {
  const s = shakeScale(piece);
  if (s <= 0) return null;
  switch (piece.kind) {
    case 'approach':
      return { intensity: 0.22 * s, duration: 2.2, frequency: 14, angular: 0.012 };
    case 'waterfall':
      return { intensity: (0.75 + Math.min(0.45, speed * 0.022)) * s, duration: 2.8, frequency: 8, angular: 0.04 };
    case 'splash':
      return { intensity: 0.28 * s, duration: 1.4, frequency: 16, angular: 0.008 };
    default:
      return null;
  }
}
