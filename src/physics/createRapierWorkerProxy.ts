import { RapierWorkerProxy } from './RapierWorkerProxy';
import { claimRapierWorker, spawnRapierWorker } from './rapierWorkerSpawn';

/** The proxy a raft session talks to the worker through: the prewarmed thread when Start spawned one. */
export function createRapierWorkerProxy(): RapierWorkerProxy {
  return new RapierWorkerProxy(claimRapierWorker() ?? spawnRapierWorker());
}
