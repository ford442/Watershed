/**
 * leagueBoards.ts — reading the boards, and taking a rival off one (#660 C).
 */
import type { MapRegistryId } from '../../maps/registry';
import { LEAGUE_URL } from '../../config/league';
import { importRivalGhost } from '../ghost/rivalGhostUrl';
import type { LeagueBoardReply, LeagueRivalReply, LeagueRiversReply } from '../runRecord/leagueContract';
import { leagueCall, type LeagueResult } from './leagueApi';
import { getLeagueDevice } from './leagueDevice';

/** A board; asked with the device's key when it has one, so its own entry is marked. */
export const fetchBoard = (key: string): Promise<LeagueResult<LeagueBoardReply>> =>
  leagueCall('GET', `/v1/boards/${key}`, { key: getLeagueDevice()?.key });

/** The entry to race next: the nearest time above this device's own that has a ghost. */
export const fetchRival = (key: string): Promise<LeagueResult<LeagueRivalReply>> =>
  leagueCall('GET', `/v1/boards/${key}/rival`, { key: getLeagueDevice()?.key });

/** The Workshop rivers with a board this week. */
export const fetchRivers = (): Promise<LeagueResult<LeagueRiversReply>> => leagueCall('GET', '/v1/rivers');

/** A ranked river's level JSON. Untrusted: the caller validates it as it would a file. */
export const fetchRiver = (hash: string): Promise<LeagueResult<unknown>> => leagueCall('GET', `/v1/rivers/${hash}`);

/** Load an entry's ghost as the rival on `mapId`. False when it is gone or not a ghost of that map. */
export const loadLeagueRival = (entryId: string, mapId: MapRegistryId): Promise<boolean> =>
  importRivalGhost(`${LEAGUE_URL}/v1/entries/${entryId}/ghost`, mapId);
