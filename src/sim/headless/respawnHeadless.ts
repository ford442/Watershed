/**
 * respawnHeadless.ts — the wipeout screen's "respawn", for a headless run (#577 D.1).
 *
 * The page's `handleRespawn` (experience/hooks/useExperienceWorld.ts), step for step: clear the
 * wipeout, put the body on the respawn segment's spawn point (the map's checkpoint the lifecycle
 * resolved, `respawnSegmentIndex`) — or the player spawn when the treadmill never published one —
 * still, and reset the score session, which on the page also restarts the ghost recording, the
 * split recorder and the sim clock (`watershed-run-reset`). A report that wants the whole run's
 * timeline keeps its own (report/runReport.ts).
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { PLAYER_SPAWN } from '../../constants/game';
import { runGameStore } from '../../systems/GameState';
import { respawnPoint } from '../../systems/map/respawnPoint';
import { resetScoreSystemState } from '../../systems/score/ScoreSystem';
import type { HeadlessRun } from './createHeadlessRun';
import { readHeadless } from './stepHeadless';

/** Respawn `run` as the page's wipeout screen does. Returns the segment it respawned on. */
export function respawnHeadless(run: HeadlessRun): number {
  return readHeadless(run, () => {
    const store = runGameStore(run.ctx.run).hook;
    const state = store.getState();
    state.setIsWipeout(false);
    const segment = state.respawnSegmentIndex;
    const spawn = respawnPoint(state.spawnPoints, segment);
    const target = spawn ?? { x: PLAYER_SPAWN.position[0], y: PLAYER_SPAWN.position[1], z: PLAYER_SPAWN.position[2] };
    run.body.setTranslation({ x: target.x, y: target.y, z: target.z }, true);
    run.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    run.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    resetScoreSystemState();
    return segment;
  });
}
