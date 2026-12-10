/**
 * cosmetics.ts — what the hull, paddle and prop-pack unlocks look like (#611 A).
 * Data only: no three, no React. The sky grades, which the boot path reads, live
 * in skyVariants.ts, so these tables load with their lazy readers (the raft, the
 * Journey screen, the Workshop) instead of riding the entry.
 *
 * The ids are unlocks.ts's; a slot's default maps to null here (the pre-#611 look).
 */

/** Raft hull finish: the dry colour the wet tint darkens from. */
export const RAFT_SKINS: Readonly<Record<string, string | null>> = {
  'raftSkin.classic': null,
  'raftSkin.birch': '#d9c7a1',
  'raftSkin.moss': '#55703c',
  'raftSkin.ember': '#a3401f',
  'raftSkin.glacier': '#9cc6d8',
};

export interface PaddleLook {
  readonly shaft: string;
  readonly blade: string;
}

/** A pair of paddles stowed on the deck; null draws none (the raft as it was). */
export const PADDLES: Readonly<Record<string, PaddleLook | null>> = {
  'paddle.none': null,
  'paddle.ash': { shaft: '#cdb88c', blade: '#b4955f' },
  'paddle.coral': { shaft: '#5c3f2c', blade: '#ff7f66' },
  'paddle.carbon': { shaft: '#24282d', blade: '#454b55' },
};

/**
 * Workshop prop packs: one-click decoration sets for a segment, every count
 * inside the level schema's maximum for its kind (cosmetics.test.ts checks).
 */
export const PROP_PACKS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'props.autumnGrove': { trees: 28, fallingLeaves: 22, floatingLeaves: 12, mushrooms: 14, ferns: 10, pinecones: 16 },
  'props.wetland': { reeds: 30, waterLilies: 16, dragonflies: 10, fish: 12, driftwood: 8, mist: 6 },
  'props.nightLife': { fireflies: 18, mist: 10, mushrooms: 18, ferns: 16, grass: 40 },
};
