/**
 * swimmerBody.ts — the swimmer's Rapier body, and the groups that keep it off the hull (#624 A).
 *
 * The swimmer is a ball on the main-thread Rapier world (the page's,
 * a headless run's own), made on a capsize and removed on the climb aboard: a swimmer
 * lies in the water, so the shape is low (an upright capsule stood on the delta's shallow bed
 * and never swam). It is a
 * floating water body (WaterForceRegistry), so the SWE field's buoyancy and current drag move it
 * on either water-force path, exactly as debris; the swimmer system adds the strokes.
 *
 * Collision groups (Rapier `(membership << 16) | filter`): the hull is a member of RAFT_GROUP
 * only, the swimmer of SWIMMER_GROUP and filters RAFT_GROUP out, so the capsule never shoves the
 * raft it is climbing onto (on the page's Rapier-worker path the raft here is a mirror, whose pose
 * the worker overwrites each step). Every other collider keeps Rapier's default all-groups, so
 * the hull still meets everything it met before, and the swimmer meets the canyon.
 */
import type { Rapier, RapierPhysicsWorld, RapierRigidBody } from '../../physics/rapierModule';
import type { RapierBody, Vec3Like } from '../../physics/rapierTypes';
import { WATER_PHYSICS } from '../../constants/waterPhysics';
import type { SwimmerSimBinding } from './swimmerSimSystem';

const RAFT_GROUP = 0x0002;
const SWIMMER_GROUP = 0x0004;

/** The raft hull's colliders: in their own group, filtering nothing out. */
export const RAFT_COLLISION_GROUPS = (RAFT_GROUP << 16) | 0xffff;
/** The swimmer: its own group, and everything but the hull. */
export const SWIMMER_COLLISION_GROUPS = (SWIMMER_GROUP << 16) | (0xffff & ~RAFT_GROUP);

/**
 * The swimmer's shape and model mass. Rapier carries the model's mass × 0.001, the scale the
 * water force works in (waterForceAuthority.ts, WATER_FORCE_IMPULSE_SCALE); `VOLUME` is what the
 * buoyancy displaces — a little over the mass's worth of water, so a still swimmer floats with
 * the centre about 0.13 m under the surface (forces.cpp's 0.35 m hull band) and the head out.
 */
export const SWIMMER_BODY = {
  /** The ball's radius (m). */
  RADIUS: 0.3,
  /** Model mass (kg). */
  MASS: 75,
  /** Displaced volume when fully under (m³). */
  VOLUME: 0.085,
  DRAG_COEFFICIENT: 1.0,
  FRONTAL_AREA: 0.25,
  LINEAR_DAMPING: 0.6,
} as const;

/** Rapier's mass for the model mass: the water force's scale. */
export const SWIMMER_RAPIER_MASS = SWIMMER_BODY.MASS * 0.001;

type RapierLike = Pick<Rapier, 'RigidBodyDesc' | 'ColliderDesc'>;
type WorldLike = Pick<RapierPhysicsWorld, 'createRigidBody' | 'createCollider' | 'removeRigidBody'>;

/** Make the swimmer at `at`: upright (rotations locked), its velocity `vel`. */
export function createSwimmerBody(rapier: RapierLike, world: WorldLike, at: Vec3Like, vel: Vec3Like): RapierBody {
  const desc = rapier.RigidBodyDesc.dynamic()
    .setTranslation(at.x, at.y, at.z)
    .setLinvel(vel.x, vel.y, vel.z)
    .setLinearDamping(SWIMMER_BODY.LINEAR_DAMPING)
    .setAngularDamping(WATER_PHYSICS.ANGULAR_DAMPING)
    .lockRotations();
  const body = world.createRigidBody(desc);
  world.createCollider(
    rapier.ColliderDesc.ball(SWIMMER_BODY.RADIUS)
      .setMass(SWIMMER_RAPIER_MASS)
      // Wading, not dragging: the bed does not hold a swimmer back (the water's drag does).
      .setFriction(0)
      .setCollisionGroups(SWIMMER_COLLISION_GROUPS),
    body,
  );
  body.userData = { isPlayer: true, swimmer: true };
  return body as unknown as RapierBody;
}

/** Remove a body `createSwimmerBody` made (its collider goes with it). */
export function removeSwimmerBody(world: WorldLike, body: RapierBody): void {
  world.removeRigidBody(body as unknown as RapierRigidBody);
}

/** A swimmer binding on `world` (the page's, a headless run's) for the raft `getRaftBody` returns. */
export function swimmerWorldBinding(
  rapier: RapierLike,
  world: WorldLike,
  getRaftBody: () => RapierBody | null,
): SwimmerSimBinding {
  return {
    getRaftBody,
    spawnSwimmer: (at, vel) => createSwimmerBody(rapier, world, at, vel),
    removeSwimmer: (body) => removeSwimmerBody(world, body),
  };
}
