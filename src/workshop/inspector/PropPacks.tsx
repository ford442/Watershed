/**
 * PropPacks.tsx — the Journey's Workshop prop packs (#611 A): one click sets a
 * segment's decorations to a themed set. Owned packs apply; the rest say what
 * they cost on the Journey screen. Looks only: a pack is decoration counts
 * inside the schema's limits, never a gameplay field.
 */
import React, { useSyncExternalStore } from 'react';
import { PROP_PACKS } from '../../systems/journey/cosmetics';
import { hasUnlock, subscribeCosmetics } from '../../systems/journey/cosmeticsRuntime';
import { UNLOCKS } from '../../systems/journey/unlocks';

const PACKS = UNLOCKS.filter((u) => u.kind === 'propPack');

/** The Workshop is English-only (its own strings); the Journey screen names these through t(). */
const PACK_LABELS: Readonly<Record<string, string>> = {
  'props.autumnGrove': 'Autumn grove',
  'props.wetland': 'Wetland',
  'props.nightLife': 'Night life',
};

const ownedKey = () => PACKS.filter((p) => hasUnlock(p.id)).map((p) => p.id).join(',');

export function PropPacks({ onApply }: { onApply: (decorations: Record<string, number>) => void }) {
  const owned = useSyncExternalStore(subscribeCosmetics, ownedKey, ownedKey).split(',');
  return (
    <div className="ws-packs" role="group" aria-label="Prop packs">
      {PACKS.map((pack) => {
        const label = PACK_LABELS[pack.id] ?? pack.id;
        const preset = PROP_PACKS[pack.id];
        const mine = owned.includes(pack.id) && !!preset;
        return (
          <button
            key={pack.id}
            type="button"
            className="ws-btn ws-pack"
            disabled={!mine}
            aria-label={mine ? `Apply the ${label} prop pack` : `${label}: locked, ${pack.cost} River Stones on the Journey screen`}
            title={mine ? `Set this segment’s decorations to the ${label} pack` : `Unlock on the Journey screen for ${pack.cost} River Stones`}
            onClick={() => preset && onApply({ ...preset })}
          >
            {label}
            {!mine && <span className="ws-pack-cost"> · {pack.cost} ◆</span>}
          </button>
        );
      })}
    </div>
  );
}
