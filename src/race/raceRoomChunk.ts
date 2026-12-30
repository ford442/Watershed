/**
 * raceRoomChunk.ts — the race room's one lazy chunk (#671): signalling, the peer connection, the
 * lobby, the run's stage and its results. Not precached (scripts/precache-plan.mjs): a race needs
 * the network anyway. Whoever opens the room loads it first, and says so when it cannot.
 */
import { withLevels } from '../maps/levelStore';
import { lazyModule } from '../utils/lazyModule';

export const raceRoom = lazyModule(() => withLevels(import('./raceRoom')));
