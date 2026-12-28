/**
 * unlocks.ts — what River Stones buy (#611 A).
 *
 * Cosmetic or access only, never a stat: a raft hull finish, a pair of paddles,
 * a sky grade for one time of day, a Workshop prop pack, the raft on every map, the kayak.
 * None of them is read by the sim (the dependency-direction check keeps
 * cosmeticsRuntime out of the headless closure), so no balance baseline moves
 * when a player unlocks one. The look data lives in cosmetics.ts.
 *
 * Every slot has a free default the ledger starts equipped with; the default
 * of each slot is the game exactly as it looked before #611.
 */

/** Slots a player equips one of. */
export type CosmeticSlot = 'raftSkin' | 'paddle' | 'sky';
export type UnlockKind = CosmeticSlot | 'propPack' | 'access';

export const UNLOCK_IDS = [
  'raftSkin.classic',
  'raftSkin.birch',
  'raftSkin.moss',
  'raftSkin.ember',
  'raftSkin.glacier',
  'paddle.none',
  'paddle.ash',
  'paddle.coral',
  'paddle.carbon',
  'sky.natural',
  'sky.pastelDawn',
  'sky.emberDusk',
  'sky.aurora',
  'props.autumnGrove',
  'props.wetland',
  'props.nightLife',
  'access.raftEverywhere',
  'access.kayak',
] as const;

export type UnlockId = (typeof UNLOCK_IDS)[number];

export interface UnlockDef {
  readonly id: UnlockId;
  readonly kind: UnlockKind;
  /** River Stones; 0 = owned from the start. */
  readonly cost: number;
  /** A campaign map that must have been finished before it can be bought. */
  readonly requiresFinish?: string;
}

const def = (id: UnlockId, kind: UnlockKind, cost: number, requiresFinish?: string): UnlockDef =>
  requiresFinish ? { id, kind, cost, requiresFinish } : { id, kind, cost };

/** The catalog, in the Journey screen's order. */
export const UNLOCKS: ReadonlyArray<UnlockDef> = Object.freeze([
  def('raftSkin.classic', 'raftSkin', 0),
  def('raftSkin.birch', 'raftSkin', 10),
  def('raftSkin.moss', 'raftSkin', 15),
  def('raftSkin.ember', 'raftSkin', 20),
  def('raftSkin.glacier', 'raftSkin', 30),
  def('paddle.none', 'paddle', 0),
  def('paddle.ash', 'paddle', 8),
  def('paddle.coral', 'paddle', 12),
  def('paddle.carbon', 'paddle', 18),
  def('sky.natural', 'sky', 0),
  def('sky.pastelDawn', 'sky', 20),
  def('sky.emberDusk', 'sky', 25),
  def('sky.aurora', 'sky', 40),
  def('props.autumnGrove', 'propPack', 12),
  def('props.wetland', 'propPack', 12),
  def('props.nightLife', 'propPack', 16),
  def('access.raftEverywhere', 'access', 35),
  def('access.kayak', 'access', 30, 'meander'),
]);

const BY_ID: ReadonlyMap<string, UnlockDef> = new Map(UNLOCKS.map((u) => [u.id, u]));

export function isUnlockId(id: unknown): id is UnlockId {
  return typeof id === 'string' && BY_ID.has(id);
}

export function unlockDef(id: UnlockId): UnlockDef {
  const found = BY_ID.get(id);
  if (!found) throw new Error(`[unlocks] unknown unlock ${id}`);
  return found;
}

export const COSMETIC_SLOTS: ReadonlyArray<CosmeticSlot> = ['raftSkin', 'paddle', 'sky'];

export function isCosmeticSlot(kind: UnlockKind): kind is CosmeticSlot {
  return kind === 'raftSkin' || kind === 'paddle' || kind === 'sky';
}

/** What every slot starts on: the pre-#611 look. */
export const DEFAULT_EQUIPPED: Readonly<Record<CosmeticSlot, UnlockId>> = Object.freeze({
  raftSkin: 'raftSkin.classic',
  paddle: 'paddle.none',
  sky: 'sky.natural',
});

/** Owned by every player from the first boot. */
export const FREE_UNLOCKS: ReadonlyArray<UnlockId> = UNLOCKS.filter((u) => u.cost === 0).map((u) => u.id);
