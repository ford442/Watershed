/** Which rivers a race can be on (#671, #684): one with a finish. */
import { describe, expect, it } from 'vitest';
import '../maps/levelsSync';
import { ACTIVE_MAP_ID, mapRegistryIds } from '../maps/registry';
import { NO_ASSISTS } from '../systems/settings/access';
import { TERMS } from '../testing/raceTestKit';
import { raceableMap, resolveTerms } from './raceRiver';

describe('raceRiver', () => {
  it('refuses terms on an endless river as a map this page does not have', () => {
    const side = (mapId: string) => resolveTerms({ ...TERMS, mapId }, null, NO_ASSISTS).side;
    expect(side('expedition')).toMatchObject({ map: null, mapRevision: null });
    expect(side('meander').map?.id).toBe('meander');
  });

  it('opens a room on the menu’s map, but for an expedition', () => {
    expect(raceableMap('expedition')).toBe(ACTIVE_MAP_ID);
    for (const id of mapRegistryIds()) if (id !== 'expedition') expect(raceableMap(id)).toBe(id);
  });
});
