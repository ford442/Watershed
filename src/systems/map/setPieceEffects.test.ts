import { describe, expect, it } from 'vitest';
import { getMapDefinition, type MapRegistryId } from '../../maps/registry';
import { JSONMapManager } from './MapSystem';
import { resolveSetPiece } from './setPiece';
import { audioPhaseOf, fallEntry, waterfallFxIntensity, waterfallRumble } from './setPieceEffects';

const pieceAt = (mapId: MapRegistryId, index: number) => {
  const manager = new JSONMapManager(getMapDefinition(mapId).levelData);
  return resolveSetPiece((i) => manager.getChunkConfig(i), index);
};

describe('set-piece effects', () => {
  it("plays the meander's first fall as it was tuned", () => {
    expect(waterfallRumble(pieceAt('meander', 13), 20)).toBeCloseTo(0.09, 9);
    expect(waterfallRumble(pieceAt('meander', 14), 20)).toBeCloseTo(0.24, 9);
    expect(waterfallRumble(pieceAt('meander', 15), 20)).toBeCloseTo(0.06, 9);
    expect([13, 14, 15].map((i) => waterfallFxIntensity(pieceAt('meander', i)))).toEqual([0.45, 1, 0.55]);
    expect(fallEntry(pieceAt('meander', 14), 100)).toEqual({
      shake: { intensity: 1.2, duration: 2.8, frequency: 8, angular: 0.04 },
      boost: { intensity: 1.1, duration: 1.0 },
    });
    expect(fallEntry(pieceAt('meander', 13), 100)!.shake.intensity).toBe(0.22);
    expect(fallEntry(pieceAt('meander', 15), 100)!.shake.intensity).toBe(0.28);
    expect([12, 13, 14, 15, 16, 20].map((i) => audioPhaseOf(pieceAt('meander', i))))
      .toEqual(['meander', 'approach', 'waterfall', 'splash', 'pond', 'rapids']);
  });

  it("gives each other map's own drop the same treatment", () => {
    for (const [mapId, drop] of [['glacial', 12], ['hydro', 7], ['lumber', 10]] as const) {
      const fall = pieceAt(mapId, drop);
      expect(audioPhaseOf(fall)).toBe('waterfall');
      expect(waterfallRumble(fall, 20)).toBeGreaterThan(0.15);
      expect(waterfallFxIntensity(fall)).toBeGreaterThan(0.8);
      expect(fallEntry(fall, 0)!.boost).toBeDefined();
    }
  });

  it('does nothing on a segment with no fall by it', () => {
    for (const [mapId, index] of [['delta', 13], ['delta', 14], ['delta', 15], ['glacial', 14], ['hydro', 14]] as const) {
      const piece = pieceAt(mapId, index);
      expect(waterfallRumble(piece, 20)).toBe(0);
      expect(waterfallFxIntensity(piece)).toBe(0);
      expect(fallEntry(piece, 20)).toBeNull();
    }
  });
});
