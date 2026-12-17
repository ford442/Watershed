/**
 * biomePacks — which authored pack a biome draws from, and which prop replaces which pooled
 * primitive (#597 C.1 / D.1). The entry-safe half of the biome-pack runtime.
 *
 * TrackSegment, Rock, Driftwood and CanyonDecorations are on the boot path, so what they
 * import must stay small: these tables, and two functions that reach the heavy half —
 * AssetRegistry, AssetPack, the GLB parser, `packPoolGeometry` — through one dynamic import.
 * Nothing is fetched until a segment of a biome with a pack mounts.
 */
import type { BiomeId } from '../configs/biomes';
import type { PoolGeometryUpgrade } from '../rendering/instancing/instancePoolTypes';
import type { AssetProp } from './AssetRegistry';
import type { PackId } from './packManifest';
import { lazyModule } from '../utils/lazyModule';

/** The pack a biome's segments draw from; biomes without one keep their primitives. */
const BIOME_PACKS: Partial<Record<BiomeId, PackId>> = {
  glacialMelt: 'glacial',
  glacier: 'glacial',
  lumberFlume: 'lumber',
  hydroDam: 'hydro',
  slotCanyon: 'canyon',
  delta: 'delta',
};

/** A pooled decoration kind that has pack meshes (the pool spec ids that take an upgrade). */
export type PooledPropKind = 'rock-scatter' | 'driftwood' | 'canyon-deco-boulder' | 'canyon-deco-wall-rock';

/**
 * Which authored prop replaces a pooled primitive, per biome pack. A kind with no row for the
 * segment's pack keeps its primitive. One place to grow the mapping as packs fill in more of
 * the placement categories. (Fitting scales a prop to the primitive's largest extent, so a
 * row pairs props of a similar shape: logs for logs, rocks for rocks.)
 */
const POOLED_PROPS: Record<PooledPropKind, Partial<Record<PackId, AssetProp>>> = {
  'rock-scatter': {
    glacial: 'glacial.erratic',
    hydro: 'hydro.concrete-block',
    canyon: 'canyon.rubble',
    delta: 'delta.mud-mound',
  },
  driftwood: {
    lumber: 'lumber.log',
    delta: 'delta.driftwood',
  },
  'canyon-deco-boulder': { canyon: 'canyon.boulder' },
  'canyon-deco-wall-rock': { canyon: 'canyon.slab' },
};

/** The heavy half: the registry, the loader and the pool-geometry conform. */
const runtime = lazyModule(() => import('./packPoolGeometry'));

/** The pack a biome draws from, or null (primitives only). */
export function packForBiome(biome: BiomeId): PackId | null {
  return BIOME_PACKS[biome] ?? null;
}

/** The authored prop that replaces pooled `kind` in `biome`, or null (keep the primitive). */
export function pooledPropFor(kind: PooledPropKind, biome: BiomeId): AssetProp | null {
  const pack = packForBiome(biome);
  return pack ? (POOLED_PROPS[kind][pack] ?? null) : null;
}

/**
 * Start loading every prop of `biome`'s pack. Called when a segment of that biome joins the
 * treadmill — several segments (one reach) before the player reaches it — so the pack is
 * fetched and parsed on the sim worker while the old biome is still on screen. Idempotent.
 */
export function preloadBiomeAssets(biome: BiomeId): void {
  const pack = packForBiome(biome);
  if (!pack) return;
  runtime.load().then(
    (m) => m.requestPackProps(pack),
    (error: unknown) => console.warn(`[assets] biome pack runtime failed to load; '${pack}' keeps its primitives`, error),
  );
}

const upgrades = new Map<AssetProp, PoolGeometryUpgrade>();

/**
 * The `<PooledInstances upgrade>` for `kind` in `biome`, or null when the biome's pack has no
 * prop for it. One object per prop (its id joins the pool key). `resolve` answers null until
 * the runtime chunk and the prop's pack have both landed.
 */
export function pooledPackUpgrade(kind: PooledPropKind, biome: BiomeId): PoolGeometryUpgrade | null {
  const prop = pooledPropFor(kind, biome);
  if (!prop) return null;
  let upgrade = upgrades.get(prop);
  if (!upgrade) {
    upgrade = {
      id: prop,
      resolve(template) {
        const m = runtime.get();
        if (!m) {
          void runtime.load().catch(() => {});
          return null;
        }
        return m.packGeometryUpgrade(prop).resolve(template);
      },
    };
    upgrades.set(prop, upgrade);
  }
  return upgrade;
}
