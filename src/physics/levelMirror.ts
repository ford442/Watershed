/**
 * levelMirror.ts — the raft worker's view of the level (#465 C2, #657 C.2).
 *
 * The Rapier worker's world is the streamed level, not an authored floor: it
 * gets each segment's physics plan as the main thread's `LevelPhysicsWorld`
 * makes it live, every floor swap, and every board or pillar that goes. Floating
 * debris moves on the main thread (the water forces act there), so its poses and
 * velocities ride with each STEP and the worker's copies are set to them.
 *
 * Not mirrored: pillar fragments (they live four seconds). Break *events* come
 * from the main thread, whose raft body mirrors the worker's state.
 */
import type { LevelChange, LevelPhysicsWorld } from './levelWorld/LevelPhysicsWorld';
import type { LevelMirrorCommand } from './rapierWorkerProtocol';

/** The slice of RapierWorkerProxy the mirror drives. */
export interface LevelMirrorSink {
  applyLevelChange(change: LevelMirrorCommand, transfer: Transferable[]): Promise<void>;
}

export interface LevelMirrorAttachment {
  /** Every change issued so far has been acknowledged (or failed). */
  settled(): Promise<void>;
  /** Stop streaming. Safe after the proxy is disposed. */
  detach(): void;
}

/** Copies: the main thread keeps its own plan and floor, and the copies are transferred. */
function commandFor(change: LevelChange): { command: LevelMirrorCommand; transfer: Transferable[] } {
  const floorCopy = (floor: { vertices: Float32Array; indices: Uint32Array } | null) =>
    floor && { vertices: floor.vertices.slice(), indices: floor.indices.slice() };
  if (change.type === 'add') {
    const plan = change.plan.buffer.slice(0);
    const floor = floorCopy(change.floor);
    return {
      command: { type: 'add', plan, floor },
      transfer: floor ? [plan, floor.vertices.buffer, floor.indices.buffer] : [plan],
    };
  }
  if (change.type === 'floor') {
    const floor = floorCopy(change.floor);
    return { command: { ...change, floor }, transfer: floor ? [floor.vertices.buffer, floor.indices.buffer] : [] };
  }
  return { command: change, transfer: [] };
}

/** Send `level` as it stands into `sink`, then every change until detached. */
export function attachLevelMirror(level: LevelPhysicsWorld, sink: LevelMirrorSink): LevelMirrorAttachment {
  let detached = false;
  const pending = new Set<Promise<void>>();
  const off = level.subscribe((change) => {
    const { command, transfer } = commandFor(change);
    const sent: Promise<void> = sink
      .applyLevelChange(command, transfer)
      .catch((error) => {
        if (!detached) console.warn(`[levelMirror] ${change.type} failed`, error);
      })
      .finally(() => pending.delete(sent));
    pending.add(sent);
  });
  return {
    settled: () => Promise.all(pending).then(() => undefined),
    detach: () => {
      detached = true;
      off();
    },
  };
}

/** Resolves once the level has a live segment: ground for the raft. */
export function whenLevelLive(level: LevelPhysicsWorld): { promise: Promise<void>; cancel: () => void } {
  let off = () => {};
  const promise = new Promise<void>((resolve) => {
    off = level.subscribe((change) => {
      if (change.type === 'add') resolve();
    });
  });
  void promise.then(() => off());
  return { promise, cancel: () => off() };
}
