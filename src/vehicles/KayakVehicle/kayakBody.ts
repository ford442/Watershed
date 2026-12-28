/**
 * kayakBody.ts — the kayak's Rapier body: one slick capsule lying along the keel (a box catches
 * its edges on the canyon's triangles at speed), free to yaw and locked in pitch and
 * roll (the hull's lean is the roll machine's, kayakRoll.ts, so no knock can leave it on its side
 * with no roll to make). The page and a headless run make it here.
 */
import { PLAYER_SPAWN } from '../../constants/game';
import type { Rapier, RapierPhysicsWorld, RapierRigidBody } from '../../physics/rapierModule';
import { RAFT_COLLISION_GROUPS } from '../swimmer/swimmerBody';
import { BOULDER, type KayakBoulder } from './kayakBoulders';
import { KAYAK } from './kayakTuning';

export function createKayakBody(rapier: Rapier, world: RapierPhysicsWorld): RapierRigidBody {
  const [x, y, z] = PLAYER_SPAWN.position;
  const body = world.createRigidBody(
    rapier.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .setLinearDamping(KAYAK.LINEAR_DAMPING)
      .setAngularDamping(KAYAK.ANGULAR_DAMPING)
      .enabledRotations(false, true, false)
      // Narrow and quick: it must not pass through a plank between two steps.
      .setCcdEnabled(true),
  );
  body.userData = { isPlayer: true };
  const radius = KAYAK.HALF_WIDTH;
  // A capsule's axis is y: a quarter turn about x lays it along z.
  const quarter = Math.SQRT1_2;
  world.createCollider(
    rapier.ColliderDesc.capsule(KAYAK.HALF_LENGTH - radius, radius)
      .setRotation({ x: quarter, y: 0, z: 0, w: quarter })
      .setMass(KAYAK.MASS)
      .setRestitution(KAYAK.RESTITUTION)
      .setFriction(KAYAK.FRICTION)
      .setFrictionCombineRule(rapier.CoefficientCombineRule.Min)
      // In the hull's group, so the swimmer beside it does not collide with it (#624 A).
      .setCollisionGroups(RAFT_COLLISION_GROUPS),
    body,
  );
  return body;
}

/** A boulder as a fixed column the hull cannot climb; returns its removal. */
export function kayakBoulderSolid(rapier: Rapier, world: RapierPhysicsWorld, boulder: KayakBoulder): () => void {
  const collider = world.createCollider(
    rapier.ColliderDesc.cylinder(BOULDER.HALF_HEIGHT, boulder.radius)
      .setTranslation(boulder.x, boulder.sheetY + BOULDER.FREEBOARD - BOULDER.HALF_HEIGHT, boulder.z)
      .setFriction(KAYAK.FRICTION)
      .setRestitution(KAYAK.RESTITUTION),
  );
  return () => world.removeCollider(collider, false);
}
