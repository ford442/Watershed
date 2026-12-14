import schema from '../../formats/level.schema.json';
import { PADDLES, PROP_PACKS, RAFT_SKINS } from './cosmetics';
import { SKY_VARIANTS } from './skyVariants';
import { DEFAULT_EQUIPPED, UNLOCKS, UNLOCK_IDS } from './unlocks';

const TABLES = { raftSkin: RAFT_SKINS, paddle: PADDLES, sky: SKY_VARIANTS, propPack: PROP_PACKS } as const;

describe('unlock catalog', () => {
  it('lists every id once, cosmetic or access only', () => {
    expect(UNLOCKS.map((u) => u.id)).toEqual([...UNLOCK_IDS]);
    for (const u of UNLOCKS) expect(['raftSkin', 'paddle', 'sky', 'propPack', 'access']).toContain(u.kind);
  });

  it('gives each slot one free default that looks like the game before #611', () => {
    for (const [slot, id] of Object.entries(DEFAULT_EQUIPPED)) {
      expect(UNLOCKS.find((u) => u.id === id)).toMatchObject({ kind: slot, cost: 0 });
      expect(TABLES[slot as keyof typeof TABLES][id]).toBeNull();
    }
    expect(UNLOCKS.filter((u) => u.cost === 0)).toHaveLength(Object.keys(DEFAULT_EQUIPPED).length);
  });

  it('has look data for every cosmetic and prop pack', () => {
    for (const u of UNLOCKS) {
      if (u.kind === 'access') continue;
      expect(Object.prototype.hasOwnProperty.call(TABLES[u.kind], u.id), u.id).toBe(true);
    }
  });

  it('keeps every prop-pack count inside the level schema', () => {
    const decorations = schema.properties.segments.items.properties.decorations.properties as Record<
      string,
      { maximum?: number; oneOf?: Array<{ maximum?: number }> }
    >;
    for (const [pack, counts] of Object.entries(PROP_PACKS)) {
      for (const [kind, n] of Object.entries(counts)) {
        const rule = decorations[kind];
        expect(rule, `${pack}: ${kind}`).toBeDefined();
        const max = rule.maximum ?? rule.oneOf?.[0]?.maximum ?? 0;
        expect(n, `${pack}: ${kind}`).toBeLessThanOrEqual(max);
      }
    }
  });
});
