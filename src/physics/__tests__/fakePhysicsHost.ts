/** A physics host with an empty level and `onStep` in place of the solver, for vehicle system tests. */
import type { PhysicsHost } from '../rapierWorldSimSystem';

export function fakePhysicsHost(onStep: (dt: number) => void): PhysicsHost {
  const world = { timestep: 0, step: () => onStep(world.timestep) };
  return {
    world,
    queue: {},
    level: { beforeStep: () => {}, afterStep: () => {}, reset: () => {}, events: [] },
  } as unknown as PhysicsHost;
}
