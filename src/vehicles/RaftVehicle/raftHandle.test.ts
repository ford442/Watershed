import { describe, expect, it, vi } from 'vitest';
import { loadRapier } from '../../physics/rapierModule';
import { createRaftBody } from './raftBody';
import { raftHandle } from './raftHandle';

describe('raftHandle', () => {
  it('moves the worker\'s raft with the page\'s, once the worker owns it', async () => {
    const rapier = await loadRapier();
    const world = new rapier.World({ x: 0, y: -20, z: 0 });
    const body = createRaftBody(rapier, world);
    const setPose = vi.fn();
    let owns = false;
    const handle = raftHandle(body, { ownsBody: () => owns, setPose });

    handle.setTranslation({ x: 1, y: 2, z: 3 }, true);
    expect(body.translation()).toEqual({ x: 1, y: 2, z: 3 });
    expect(setPose).not.toHaveBeenCalled();

    owns = true;
    handle.setTranslation({ x: 4, y: 5, z: 6 }, true);
    handle.setLinvel({ x: 0, y: 0, z: 7 }, true);
    expect(setPose).toHaveBeenCalledExactlyOnceWith({ x: 4, y: 5, z: 6 }, body.rotation());
    // Everything else is the body itself.
    expect(handle.translation()).toEqual({ x: 4, y: 5, z: 6 });
    expect(body.linvel().z).toBe(7);
    expect(handle.handle).toBe(body.handle);
    world.free();
  });

  it('is the body itself without a worker', async () => {
    const rapier = await loadRapier();
    const world = new rapier.World({ x: 0, y: -20, z: 0 });
    const body = createRaftBody(rapier, world);
    expect(raftHandle(body, null)).toBe(body);
    world.free();
  });
});
