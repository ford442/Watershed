/**
 * rapierWorldSimSystem.ts — the Rapier world and its level as SimCore systems (#556 A, #657 C).
 *
 * `physics-world` (92) brings the level up to the segment the player is in, steps the world once
 * at `SIM_DT` and reads the step's contacts. `physics-events` (93) then puts what broke on the
 * event bus. `vehicle-runner` / the raft (95) read the stepped body after both and apply the
 * impulses the next world step integrates. The page and a headless run register the same two
 * systems over their own world.
 */
import { traceEnd, traceName, traceStart } from '../debug/trace/traceProbe';
import { gameEvents } from '../systems/events/GameEvents';
import type { SimSystem } from '../sim/core/SimCore';
import type { LevelPhysicsWorld } from './levelWorld/LevelPhysicsWorld';
import type { RapierEventQueue, RapierPhysicsWorld } from './rapierModule';

export const RAPIER_WORLD_SIM_ORDER = 92;
export const RAPIER_WORLD_SIM_ID = 'physics-world';
/** `world.step()` alone, without the level's upkeep around it (PhysicsPerfMonitor observes it). */
export const WORLD_STEP_SPAN = traceName('world.step');
export const PHYSICS_EVENTS_SIM_ORDER = 93;
export const PHYSICS_EVENTS_SIM_ID = 'physics-events';

/** A Rapier world with the level in it: what a page or a headless run holds one of. */
export interface PhysicsHost {
  readonly world: RapierPhysicsWorld;
  readonly queue: RapierEventQueue;
  readonly level: LevelPhysicsWorld;
}

export function createRapierWorldSimSystem({ world, queue, level }: PhysicsHost): SimSystem {
  return {
    id: RAPIER_WORLD_SIM_ID,
    order: RAPIER_WORLD_SIM_ORDER,
    step(ctx, dt) {
      level.beforeStep(ctx.segmentIndex, dt);
      world.timestep = dt;
      const traced = traceStart();
      world.step(queue);
      traceEnd(WORLD_STEP_SPAN, traced);
      level.afterStep(queue);
    },
    reset() {
      level.reset();
    },
  };
}

/** What broke this step, as game events: the dust, the splinters, the sounds listen for them. */
export function createPhysicsEventsSimSystem(level: LevelPhysicsWorld): SimSystem {
  return {
    id: PHYSICS_EVENTS_SIM_ID,
    order: PHYSICS_EVENTS_SIM_ORDER,
    step() {
      if (level.events.length === 0) return;
      for (const event of level.events.splice(0)) {
        if (event.type === 'plank') {
          gameEvents.emit('trestleBreak', {
            segmentIndex: event.segmentId,
            plankIndex: event.index,
            impactPoint: event.point,
            impactSpeed: event.speed,
            washout: event.washout,
          });
        } else {
          gameEvents.emit('pillarBreak', {
            segmentIndex: event.segmentId,
            pillarIndex: event.index,
            impactPoint: event.point,
            impactSpeed: event.speed,
            fragmentCount: event.fragments,
          });
        }
      }
    },
  };
}
