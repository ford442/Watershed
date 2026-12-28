/**
 * raftBody.ts — the raft's Rapier body: the hull's two cuboids (raftHull.ts) at density 1
 * (`WATER_PHYSICS.RAFT_BODY_MASS`, ~2.6 kg — the water force is scaled to it, #617 A) with the
 * hull's restitution and slick, `Min`-combined friction. The page and a headless run make it here
 * (#657 C); the raft's Rapier worker has its own one-box copy (rapier.worker.ts).
 */
import { PLAYER_SPAWN, RAFT } from '../../constants/game';
import { WATER_PHYSICS } from '../../constants/waterPhysics';
import type { Rapier, RapierPhysicsWorld, RapierRigidBody } from '../../physics/rapierModule';
import { RAFT_COLLISION_GROUPS } from '../swimmer/swimmerBody';
import { RAFT_HULL_COLLIDERS } from './raftHull';

export function createRaftBody(rapier: Rapier, world: RapierPhysicsWorld): RapierRigidBody {
  const [x, y, z] = PLAYER_SPAWN.position;
  const body = world.createRigidBody(
    rapier.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .setLinearDamping(WATER_PHYSICS.LINEAR_DAMPING)
      .setAngularDamping(WATER_PHYSICS.ANGULAR_DAMPING),
  );
  body.userData = { isPlayer: true };
  for (const { halfExtents, position } of RAFT_HULL_COLLIDERS) {
    world.createCollider(
      rapier.ColliderDesc.cuboid(halfExtents[0], halfExtents[1], halfExtents[2])
        .setTranslation(position[0], position[1], position[2])
        .setRestitution(RAFT.HULL_RESTITUTION)
        .setFriction(RAFT.HULL_FRICTION)
        .setFrictionCombineRule(rapier.CoefficientCombineRule.Min)
        .setCollisionGroups(RAFT_COLLISION_GROUPS),
      body,
    );
  }
  // A nudge off whatever it was created on.
  body.applyImpulse({ x: 0, y: 2, z: 0 }, true);
  return body;
}
