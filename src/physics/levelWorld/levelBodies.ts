/**
 * levelBodies.ts — a `LevelPhysicsPlan` as Rapier bodies (#657 B).
 *
 * The only code that turns a plan into bodies. `LevelPhysicsWorld` (the page, a
 * headless run) adds the run's rules on top; the raft's Rapier worker uses this
 * alone, as a mirror of the main thread's level.
 */
import type { Rapier, RapierCollider, RapierColliderDesc, RapierPhysicsWorld, RapierRigidBody } from '../rapierModule';
import { scaledHullPoints } from './hullShapes';
import { PlanField as P, PlanMotion, PlanShape, planValue, type LevelFloor, type LevelPhysicsPlan } from './planFormat';

/** A segment's live bodies. `bodies[i]` is record `i` of the plan, null once it is gone. */
export interface SegmentBodies {
  readonly plan: LevelPhysicsPlan;
  floorBody: RapierRigidBody | null;
  floorCollider: RapierCollider | null;
  readonly bodies: Array<RapierRigidBody | null>;
}

function shapeFor(rapier: Rapier, plan: LevelPhysicsPlan, i: number): RapierColliderDesc {
  const sx = planValue(plan, i, P.SX);
  const sy = planValue(plan, i, P.SY);
  const sz = planValue(plan, i, P.SZ);
  if (planValue(plan, i, P.SHAPE) === PlanShape.BOX) return rapier.ColliderDesc.cuboid(sx, sy, sz);
  const hull = rapier.ColliderDesc.convexHull(scaledHullPoints(planValue(plan, i, P.HULL), sx, sy, sz));
  if (!hull) throw new Error(`[levelBodies] segment ${plan.segmentId} body ${i}: degenerate hull`);
  return hull;
}

/** Create body `i` of a plan. A breakable one reports its contacts (`ActiveEvents`). */
function createBody(rapier: Rapier, world: RapierPhysicsWorld, plan: LevelPhysicsPlan, i: number): RapierRigidBody {
  const v = (field: number): number => planValue(plan, i, field);
  const motion = v(P.MOTION);
  const desc =
    motion === PlanMotion.DYNAMIC
      ? // Afloat, never at rest: a sleeping body would miss the water's impulses.
        rapier.RigidBodyDesc.dynamic().setCanSleep(false)
      : motion === PlanMotion.KINEMATIC
        ? rapier.RigidBodyDesc.kinematicPositionBased()
        : rapier.RigidBodyDesc.fixed();
  desc
    .setTranslation(v(P.PX), v(P.PY), v(P.PZ))
    .setRotation({ x: v(P.QX), y: v(P.QY), z: v(P.QZ), w: v(P.QW) })
    .setLinearDamping(v(P.LINEAR_DAMPING))
    .setAngularDamping(v(P.ANGULAR_DAMPING));
  const shape = shapeFor(rapier, plan, i).setFriction(v(P.FRICTION)).setRestitution(v(P.RESTITUTION));
  if (v(P.MASS) > 0) shape.setMass(v(P.MASS));
  if (v(P.BREAK_SPEED) > 0) shape.setActiveEvents(rapier.ActiveEvents.COLLISION_EVENTS);
  const body = world.createRigidBody(desc);
  world.createCollider(shape, body);
  return body;
}

/** Add a segment's bodies to `world`: the floor (or `floor`, when the river has worked it), then the records in order. */
export function addSegmentBodies(
  rapier: Rapier,
  world: RapierPhysicsWorld,
  plan: LevelPhysicsPlan,
  floor: LevelFloor | null = null,
): SegmentBodies {
  const segment: SegmentBodies = { plan, floorBody: null, floorCollider: null, bodies: [] };
  if (plan.indices.length > 0) {
    segment.floorBody = world.createRigidBody(rapier.RigidBodyDesc.fixed());
    setSegmentFloor(rapier, world, segment, floor);
  }
  for (let i = 0; i < plan.bodyCount; i += 1) segment.bodies.push(createBody(rapier, world, plan, i));
  return segment;
}

/**
 * Swap a segment's floor trimesh. The new collider is in the world before the old one leaves it,
 * in one call between two steps: a body standing there is never over a hole (#578 A).
 */
export function setSegmentFloor(rapier: Rapier, world: RapierPhysicsWorld, segment: SegmentBodies, floor: LevelFloor | null): void {
  const { plan, floorBody, floorCollider } = segment;
  if (!floorBody) return;
  const { vertices, indices } = floor ?? plan;
  const desc = rapier.ColliderDesc.trimesh(vertices, indices).setFriction(plan.floorFriction).setRestitution(plan.floorRestitution);
  segment.floorCollider = world.createCollider(desc, floorBody);
  if (floorCollider) world.removeCollider(floorCollider, false);
}

/** Take body `i` out of the world. */
export function removeSegmentBody(world: RapierPhysicsWorld, segment: SegmentBodies, i: number): void {
  const body = segment.bodies[i];
  if (!body) return;
  world.removeRigidBody(body);
  segment.bodies[i] = null;
}

/** Take a whole segment out of the world. */
export function removeSegmentBodies(world: RapierPhysicsWorld, segment: SegmentBodies): void {
  for (let i = 0; i < segment.bodies.length; i += 1) removeSegmentBody(world, segment, i);
  if (segment.floorBody) world.removeRigidBody(segment.floorBody);
  segment.floorBody = null;
  segment.floorCollider = null;
}

/** Floats per body in a debris state array: segment id, record index, position 3, rotation 4, linear and angular velocity 6. */
export const DEBRIS_STATE_STRIDE = 15;

/** Set a mirror's debris to the states its owner sent (`LevelPhysicsWorld.debrisStates`). */
export function writeDebrisStates(segments: ReadonlyMap<number, SegmentBodies>, states: Float32Array): void {
  for (let o = 0; o + DEBRIS_STATE_STRIDE <= states.length; o += DEBRIS_STATE_STRIDE) {
    const at = (i: number): number => states[o + i]!;
    const body = segments.get(at(0))?.bodies[at(1)];
    if (!body) continue;
    body.setTranslation({ x: at(2), y: at(3), z: at(4) }, true);
    body.setRotation({ x: at(5), y: at(6), z: at(7), w: at(8) }, true);
    body.setLinvel({ x: at(9), y: at(10), z: at(11) }, true);
    body.setAngvel({ x: at(12), y: at(13), z: at(14) }, true);
  }
}
