/**
 * The Rapier worker's thread, spawned ahead of the raft's mount (#623 A.2).
 *
 * A dedicated worker's startup needs its parent thread: created at the raft's
 * mount, it waits behind the world mount (Rapier, seven segments, the run's
 * first frames), and a device that blocks the main thread past the INIT
 * deadline (`RapierWorkerProxy.init`) never got worker physics, though the
 * worker answers READY within milliseconds of receiving INIT. Under SwiftShader
 * the mount blocked for 8.4 s: the 8 s deadline was timing the main thread.
 * `prewarmRaftWorker()` spawns the thread at Start, while the menu is still
 * idle, and the next proxy (`createRapierWorkerProxy`) claims it.
 *
 * The run-start path loads this lazily (`useGamePhase`, preloaded while the
 * menu shows a raft map), so the entry carries neither it nor the flag.
 */
import { resolvePhysicsWorker } from '../utils/physicsWorkerFlag';
import { useSettingsStore } from '../systems/settings/useSettingsStore';

export function spawnRapierWorker(): Worker {
  return new Worker(new URL('./rapier.worker.ts', import.meta.url), { type: 'module' });
}

// run-state: session — one spawned, unclaimed worker thread, handed to the next raft session
let spare: Worker | null = null;

/**
 * Spawn the worker thread for a raft run about to mount, when the raft will
 * use worker physics (the decision `RaftVehicle` makes). Idempotent until a
 * proxy claims it.
 */
export function prewarmRaftWorker(): void {
  if (spare || typeof Worker === 'undefined') return;
  if (!resolvePhysicsWorker({ preference: useSettingsStore.getState().physicsWorker }).enabled) return;
  spare = spawnRapierWorker();
}

/** The prewarmed thread, once; null when none is waiting. */
export function claimRapierWorker(): Worker | null {
  const worker = spare;
  spare = null;
  return worker;
}
