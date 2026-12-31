/**
 * The version of the expedition's generator and of its tables (`expeditionTables.ts`). Part of
 * every seed's identity: seed 7 of version 1 and seed 7 of version 2 are two rivers, with two run
 * keys and two best depths. Bump it with any change that moves a river or a rule of the run;
 * `generateReach.test.ts` fails when one moves without it.
 *
 * Here and not in the tables because the entry needs the number (run keys, a map's revision) and
 * the tables are a lazy chunk's.
 */
export const EXPEDITION_VERSION = 1;
