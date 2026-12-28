/**
 * runnerBody.ts — the runner's Rapier body: one capsule, damped, slick. The page and a headless
 * run make it here (#657 C).
 */
import { PLAYER_SPAWN } from '../../constants/game';
import type { Rapier, RapierPhysicsWorld, RapierRigidBody } from '../../physics/rapierModule';

export function createRunnerBody(rapier: Rapier, world: RapierPhysicsWorld): RapierRigidBody {
  const [x, y, z] = PLAYER_SPAWN.position;
  const body = world.createRigidBody(
    rapier.RigidBodyDesc.dynamic().setTranslation(x, y, z).setLinearDamping(0.35).setAngularDamping(0.9),
  );
  body.userData = { isPlayer: true };
  world.createCollider(rapier.ColliderDesc.capsule(0.4, 0.5).setFriction(0.04).setRestitution(0.15), body);
  return body;
}
