/**
 * createPhysicsHost.ts — the Rapier world every run steps (#657): the page's and a headless run's.
 *
 * The solver settings are the ones the game has always run at (they were
 * `@react-three/rapier`'s defaults, a step looser than Rapier's own); the movement and raft
 * tuning is balanced on them.
 */
import { PHYSICS } from '../constants/game';
import { LevelPhysicsWorld } from './levelWorld/LevelPhysicsWorld';
import type { Rapier } from './rapierModule';
import type { PhysicsHost } from './rapierWorldSimSystem';

export function createPhysicsHost(rapier: Rapier): PhysicsHost {
  const world = new rapier.World({ x: 0, y: PHYSICS.GRAVITY, z: 0 });
  const p = world.integrationParameters;
  p.numSolverIterations = 4;
  p.numInternalPgsIterations = 1;
  p.normalizedAllowedLinearError = 0.001;
  p.minIslandSize = 128;
  p.maxCcdSubsteps = 1;
  p.normalizedPredictionDistance = 0.002;
  p.contact_natural_frequency = 30;
  world.lengthUnit = 1;
  return { world, queue: new rapier.EventQueue(false), level: new LevelPhysicsWorld(rapier, world) };
}

export function disposePhysicsHost({ world, queue, level }: PhysicsHost): void {
  level.reset();
  queue.free();
  world.free();
}
