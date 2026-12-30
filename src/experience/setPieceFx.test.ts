import { setPieceEntryShake, setPieceRumble } from './setPieceFx';
import { NO_SET_PIECE, SHAKE_REFERENCE, type SetPiece } from '../systems/map/setPiece';

const fall = (cameraShake: number): SetPiece => ({ kind: 'waterfall', intensity: 1, cameraShake });

describe('set-piece FX', () => {
  it("scales rumble and entry shake by the fall's authored shake", () => {
    const full = fall(SHAKE_REFERENCE);
    const half = fall(SHAKE_REFERENCE / 2);
    expect(setPieceRumble(full, 10)).toBeCloseTo(0.2);
    expect(setPieceRumble(half, 10)).toBeCloseTo(0.1);
    expect(setPieceEntryShake(half, 10)!.intensity).toBeCloseTo(setPieceEntryShake(full, 10)!.intensity / 2);
  });

  it('is still off a fall, and on a fall authored with no shake', () => {
    for (const piece of [NO_SET_PIECE, fall(0), { kind: 'slot', intensity: 0, cameraShake: 0 } as const]) {
      expect(setPieceRumble(piece, 20)).toBe(0);
      expect(setPieceEntryShake(piece, 20)).toBeNull();
    }
  });
});
