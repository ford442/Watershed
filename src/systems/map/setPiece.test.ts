import { describe, expect, it } from 'vitest';
import { NO_SET_PIECE, resolveSetPiece, type SetPieceSource } from './setPiece';

const plain: SetPieceSource = { type: 'normal', biome: 'canyonSummer', width: 35 };

const river = (segments: Array<Partial<SetPieceSource>>) => (index: number) =>
  index >= 0 && index < segments.length ? { ...plain, ...segments[index] } : null;

describe('resolveSetPiece', () => {
  it('makes the approach and the splash from the neighbours of a fall', () => {
    const at = river([{}, {}, { type: 'waterfall' }, { type: 'splash' }, { type: 'pond' }]);
    expect([0, 1, 2, 3, 4].map((i) => resolveSetPiece(at, i).kind)).toEqual(['none', 'approach', 'waterfall', 'splash', 'pond']);
  });

  it('calls a splash segment with no fall behind it nothing', () => {
    expect(resolveSetPiece(river([{ type: 'splash' }, { type: 'splash' }]), 1).kind).toBe('none');
  });

  it('is a slot only while the slot canyon is narrow', () => {
    const at = river([{ biome: 'slotCanyon', width: 24 }, { biome: 'slotCanyon', width: 40 }, { width: 24 }]);
    expect([0, 1, 2].map((i) => resolveSetPiece(at, i).kind)).toEqual(['slot', 'none', 'none']);
  });

  it("scales a fall by its camera shake, and hands the approach and splash its fall's", () => {
    const at = river([{}, { type: 'waterfall', cameraShake: 0.125 }, {}]);
    expect([0, 1, 2].map((i) => resolveSetPiece(at, i).intensity)).toEqual([0.5, 0.5, 0.5]);
    expect(resolveSetPiece(river([{ type: 'waterfall' }]), 0).intensity).toBe(1);
    expect(resolveSetPiece(river([{ type: 'waterfall', cameraShake: 0 }]), 0).intensity).toBe(0);
  });

  it('gives no presentation to camera shake on a segment that is no set-piece', () => {
    expect(resolveSetPiece(river([{ cameraShake: 0.2 }]), 0)).toBe(NO_SET_PIECE);
  });

  it('has a definite gravity everywhere: 1 unless authored', () => {
    const at = river([{ gravityMultiplier: 1.35 }, {}]);
    expect(resolveSetPiece(at, 0).gravity).toBe(1.35);
    expect(resolveSetPiece(at, 1).gravity).toBe(1);
    expect(resolveSetPiece(at, 99)).toBe(NO_SET_PIECE);
  });

  it('carries the authored launch shelf', () => {
    const launchShelf = {
      rockRef: { localX: -13, localZ: -35, scale: 4 },
      triggerHalfWidth: 2, triggerHalfLength: 3, triggerHeight: 3,
      triggerDownstreamOffset: 1, triggerYOffset: 1,
    };
    expect(resolveSetPiece(river([{ launchShelf }]), 0).launchShelf).toBe(launchShelf);
  });
});
