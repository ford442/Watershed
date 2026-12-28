/**
 * raftHandle.ts — the raft body as the rest of the page holds it (`vehicleRef`).
 *
 * With the Rapier worker owning the hull, the page's body is a mirror: a respawn, a restart or
 * the harness's teleport that only wrote to it was undone by the worker's next answer, and the
 * raft stayed where it was while the level's window (#657) moved to the segment it was sent to.
 * So `setTranslation` through this handle poses the worker's raft too.
 */
import type { RapierBody } from '../../physics/rapierTypes';
import type { RaftWorkerLink } from './raftSimSystem';

export function raftHandle<B extends RapierBody>(body: B, worker: Pick<RaftWorkerLink, 'ownsBody' | 'setPose'> | null): B {
  if (!worker) return body;
  const handle = Object.create(body) as B;
  handle.setTranslation = (at, wake) => {
    body.setTranslation(at, wake);
    if (worker.ownsBody()) worker.setPose?.(at, body.rotation());
  };
  return handle;
}
