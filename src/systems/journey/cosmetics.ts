/**
 * cosmetics.ts — what each unlock looks like (#611 A). Data only: no three, no
 * React, so the sky grade can ride the entry and the raft's parts its own chunk
 * (each consumer imports the one table it reads; the rest tree-shakes away).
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
 * A sky grade for one time of day: the fog / horizon colour the sky leans to in
 * that phase, and how far. Look only — the sun, the clock and everything the sim
 * reads stay as they were.
 */
export interface SkyVariant {
  readonly phase: 'dawn' | 'golden' | 'night';
  readonly color: string;
  /** Lerp weight at the phase's peak (scaled by the phase factor each frame). */
  readonly weight: number;
  /** Extra star / milky-way opacity at night (0 = as is). */
  readonly starBoost: number;
}

export const SKY_VARIANTS: Readonly<Record<string, SkyVariant | null>> = {
  'sky.natural': null,
  'sky.pastelDawn': { phase: 'dawn', color: '#f0b3cf', weight: 0.55, starBoost: 0 },
  'sky.emberDusk': { phase: 'golden', color: '#ff5a2e', weight: 0.5, starBoost: 0 },
  'sky.aurora': { phase: 'night', color: '#0d4a44', weight: 0.75, starBoost: 0.5 },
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
