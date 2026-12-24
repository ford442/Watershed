/** The level in a world: its window, what breaks it, the floor swap, and a mirror that follows it. */
import { FLOATING_OBJECT, PHYSICS } from '../../constants/game';
import { collectWaterForceBodies } from '../../systems/water/WaterForceRegistry';
import { createPhysicsHost, disposePhysicsHost } from '../createPhysicsHost';
import { loadRapier, type Rapier } from '../rapierModule';
import type { PhysicsHost } from '../rapierWorldSimSystem';
import { attachLevelMirror } from '../levelMirror';
import type { LevelMirrorCommand } from '../rapierWorkerProtocol';
import { HullShape } from './hullShapes';
import { addSegmentBodies, writeDebrisStates, type SegmentBodies } from './levelBodies';
import { LEVEL_WINDOW_AHEAD, LEVEL_WINDOW_BEHIND } from './LevelPhysicsWorld';
import { publishedPlans, publishLevelFloor, publishLevelPlan, withdrawLevelPlan } from './levelPlans';
import { PILLAR_CRACK_SECONDS, PILLAR_FRAGMENT_LIFETIME_S } from './pillarBreak';
import { packPlan, PlanKind, PlanMotion, PlanShape, readPlan, type LevelPhysicsPlan, type PlanBody } from './planFormat';

const DT = 1 / 60;
const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };

/** A 20 × 20 floor at y = `y` for segment `id`, standing at z = -30·id. */
function floorAt(id: number, y = 0) {
  const z = -30 * id;
  return {
    vertices: new Float32Array([-10, y, z - 10, 10, y, z - 10, 10, y, z + 10, -10, y, z + 10]),
    indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
  };
}

const plank = (id: number): PlanBody => ({
  kind: PlanKind.PLANK, shape: PlanShape.BOX, motion: PlanMotion.KINEMATIC,
  position: { x: 0, y: 3, z: -30 * id }, rotation: UPRIGHT, size: { x: 2, y: 0.1, z: 1 },
  friction: 0.85, restitution: 0.05, breakSpeed: 6, index: 4,
});
const pillar = (id: number): PlanBody => ({
  kind: PlanKind.PILLAR, shape: PlanShape.HULL, motion: PlanMotion.FIXED, hull: HullShape.COLUMN_FRACTURED,
  position: { x: 0, y: 2, z: -30 * id }, rotation: UPRIGHT, size: { x: 1, y: 2, z: 1 },
  friction: 0.5, restitution: 0, breakSpeed: 8, index: 0,
});
const log = (id: number): PlanBody => ({
  kind: PlanKind.DEBRIS, shape: PlanShape.BOX, motion: PlanMotion.DYNAMIC,
  position: { x: 3, y: 2, z: -30 * id }, rotation: UPRIGHT, size: { x: 0.2, y: 0.2, z: 1 },
  friction: 0.3, restitution: 0.2, mass: 0.3, linearDamping: 0.8, angularDamping: 0.6, index: 0,
  home: { x: 0, z: -30 * id, radius: 50 },
});

function publish(id: number, bodies: PlanBody[] = []): LevelPhysicsPlan {
  const plan = readPlan(packPlan(id, { friction: 0.8, restitution: 0.1, ...floorAt(id) }, 0.25, bodies))!;
  publishLevelPlan(plan);
  return plan;
}

describe('LevelPhysicsWorld', () => {
  let rapier: Rapier;
  let host: PhysicsHost;

  beforeAll(async () => {
    rapier = await loadRapier();
  });
  beforeEach(() => {
    host = createPhysicsHost(rapier);
  });
  afterEach(() => {
    disposePhysicsHost(host);
    for (const { plan } of [...publishedPlans().values()]) withdrawLevelPlan(plan);
  });

  const step = (segment: number, steps = 1) => {
    for (let i = 0; i < steps; i += 1) {
      host.level.beforeStep(segment, DT);
      host.world.timestep = DT;
      host.world.step(host.queue);
      host.level.afterStep(host.queue);
    }
  };

  /** A tracked half-metre ball at `at` moving at `velocity`. */
  const ball = (at: [number, number, number], velocity: [number, number, number], tracked = true) => {
    const body = host.world.createRigidBody(
      rapier.RigidBodyDesc.dynamic().setTranslation(...at).setLinvel(...velocity).setCcdEnabled(true),
    );
    host.world.createCollider(rapier.ColliderDesc.ball(0.5).setMass(80), body);
    const release = tracked ? host.level.trackPlayer(body) : () => {};
    return Object.assign(body, { release });
  };

  it('is solid for the window around the furthest segment entered, whenever the plans were published', () => {
    for (let id = 0; id <= 12; id += 1) publish(id);
    step(0);
    expect(host.level.activeSegments()).toEqual([0, 1]);
    step(9);
    expect(host.level.activeSegments()).toEqual([4, 5, 6, 7, 8, 9, 10]);
    // Drifting back a segment moves nothing; a respawn behind the window brings its ground back.
    step(8);
    expect(host.level.activeSegments()).toEqual([4, 5, 6, 7, 8, 9, 10]);
    step(2);
    expect(host.level.activeSegments()).toEqual([0, 1, 2, 3]);
    expect(LEVEL_WINDOW_BEHIND + LEVEL_WINDOW_AHEAD + 1).toBe(7);
  });

  it('counts a plan that lands after its segment was due', () => {
    publish(0);
    step(0, 3);
    expect(host.level.lateSegments).toBe(0);
    publish(1);
    step(0);
    expect(host.level.lateSegments).toBe(1);
    expect(host.level.activeSegments()).toEqual([0, 1]);
  });

  it('a fast tracked body knocks a board loose; it falls, then leaves the world', () => {
    const plan = publish(0, [plank(0)]);
    ball([0, 5, 0], [0, -12, 0]);
    step(0, 20);
    expect(host.level.events).toHaveLength(1);
    expect(host.level.events[0]).toMatchObject({ type: 'plank', segmentId: 0, index: 4, washout: 0.25 });
    expect(host.level.events[0]!.speed).toBeGreaterThan(6);
    expect(host.level.body(plan, 0)!.isDynamic()).toBe(true);
    step(0, 6 * 60 + 5);
    expect(host.level.body(plan, 0)).toBeNull();
    expect(host.level.isGone(plan, 0)).toBe(true);
  });

  it('a slow landing, or a body that is no player, breaks nothing', () => {
    const plan = publish(0, [plank(0)]);
    ball([0, 3.7, 0], [0, 0, 0]);
    ball([1.4, 6, 0], [0, -14, 0], false);
    step(0, 60);
    expect(host.level.events).toEqual([]);
    expect(host.level.body(plan, 0)!.isKinematic()).toBe(true);
  });

  it('a pillar cracks, then shatters into fragments that expire', () => {
    const plan = publish(0, [pillar(0)]);
    ball([0, 2, 3], [0, 0, -14]);
    let cracked = 0;
    for (let i = 0; i < 40 && host.level.events.length === 0; i += 1) {
      step(0);
      if (host.level.crackAge(plan, 0) !== null) cracked += 1;
    }
    expect(cracked).toBe(Math.ceil(PILLAR_CRACK_SECONDS / DT - 1e-9));
    const [event] = host.level.events;
    expect(event).toMatchObject({ type: 'pillar', segmentId: 0, index: 0 });
    expect(host.level.fragments.length).toBeGreaterThan(0);
    expect(event!.type === 'pillar' && event!.fragments).toBe(host.level.fragments.length);
    expect(host.level.isGone(plan, 0)).toBe(true);
    step(0, Math.ceil(PILLAR_FRAGMENT_LIFETIME_S / DT) + 1);
    expect(host.level.fragments).toHaveLength(0);
  });

  it('floats its debris: registered with the water while live, gone with the segment', () => {
    const before = collectWaterForceBodies().length;
    publish(0, [log(0)]);
    step(0);
    expect(collectWaterForceBodies()).toHaveLength(before + 1);
    expect(collectWaterForceBodies().at(-1)!.volume).toBe(FLOATING_OBJECT.DEBRIS_VOLUME);
    step(LEVEL_WINDOW_BEHIND + 1);
    expect(collectWaterForceBodies()).toHaveLength(before);
  });

  it('swaps an eroded floor under a standing body without a gap', () => {
    publish(0);
    const body = ball([0, 0.55, 0], [0, 0, 0]);
    step(0, 60);
    expect(body.translation().y).toBeCloseTo(0.5, 1);
    const colliders = host.world.colliders.len();
    publishLevelFloor(0, floorAt(0, -1));
    step(0, 120);
    expect(host.world.colliders.len()).toBe(colliders);
    expect(body.translation().y).toBeCloseTo(-0.5, 1);
    publishLevelFloor(0, null);
    step(0);
    expect(host.level.floorTriangles()).toBe(2);
  });

  it('two runs stepped alike read the same, and a reset rebuilds the level whole', () => {
    const run = () => {
      publish(0, [plank(0), log(0)]);
      const body = ball([0, 5, 0], [0, -12, 0]);
      step(0, 90);
      const trace = [body.translation(), ...host.level.debrisStates()!];
      body.release();
      host.world.removeRigidBody(body);
      return JSON.stringify(trace);
    };
    const first = run();
    disposePhysicsHost(host);
    host = createPhysicsHost(rapier);
    expect(run()).toBe(first);
    const { plan } = publishedPlans().get(0)!;
    host.level.reset();
    expect(host.world.bodies.len()).toBe(0);
    step(0);
    expect(host.level.body(plan, 0)!.isKinematic()).toBe(true);
    expect(host.level.events).toEqual([]);
  });

  it('a mirror follows it: every segment, floor and break, and the debris where it floats', () => {
    const plan = publish(0, [plank(0), log(0)]);
    publish(1);
    step(0);
    const mirrorWorld = new rapier.World({ x: 0, y: PHYSICS.GRAVITY, z: 0 });
    const mirror = new Map<number, SegmentBodies>();
    const seen: string[] = [];
    const attachment = attachLevelMirror(host.level, {
      applyLevelChange: async (change: LevelMirrorCommand) => {
        seen.push(change.type);
        if (change.type !== 'add') return;
        const copy = readPlan(change.plan)!;
        expect(copy.buffer).not.toBe(plan.buffer);
        mirror.set(copy.segmentId, addSegmentBodies(rapier, mirrorWorld, copy, change.floor));
      },
    });
    expect(seen).toEqual(['add', 'add']);
    ball([0, 5, 0], [0, -12, 0]);
    step(0, 20);
    publishLevelFloor(0, floorAt(0, -0.5));
    step(0);
    expect(seen).toEqual(['add', 'add', 'drop', 'floor']);

    writeDebrisStates(mirror, host.level.debrisStates()!);
    const at = host.level.body(plan, 1)!.translation();
    const copied = mirror.get(0)!.bodies[1]!.translation();
    expect([copied.x, copied.y, copied.z]).toEqual([at.x, at.y, at.z]);

    attachment.detach();
    step(LEVEL_WINDOW_BEHIND + 1);
    expect(seen).toHaveLength(4);
    mirrorWorld.free();
  });
});
