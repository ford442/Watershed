/**
 * LevelPhysicsWorld.ts — the level in a Rapier world: one description, one way in (#657 B).
 *
 * The page and a headless run each hold one over their own `RAPIER.World`. It reads the run's
 * published plans (levelPlans.ts) and owns every level body: floors, rocks, logs, slot boulders,
 * trestle planks, floating debris, pillars and the fragments they leave.
 *
 * Determinism. Bodies enter and leave inside the sim step, in ascending segment order, for the
 * window `[front - BEHIND, front + AHEAD]`, where `front` is the furthest segment the run has
 * entered. So when a segment's plan was published (a worker tile's latency, React's commit
 * cadence) does not change which step its bodies appear on, and a `.wsrun` recorded in the page
 * steps the same world headless. `lateSegments` counts the exceptions: a plan that arrived after
 * its segment was already due.
 *
 * Breaking. A plank or a pillar reports its contacts; the player's speed is read *before* the
 * world step, since after it the solver has already taken the speed out of the hit. Only a
 * tracked player body breaks anything. `physics-events` (rapierWorldSimSystem.ts) turns `events`
 * into game events after the step.
 */
import { WATER_LEVEL, FLOATING_OBJECT } from '../../constants/game';
import { registerFloatingPlatform, unregisterFloatingPlatform } from '../../systems/pools/FloatingObjectRegistry';
import { registerFloatingWaterBody, unregisterFloatingWaterBody } from '../../systems/water/WaterForceRegistry';
import type { Rapier, RapierEventQueue, RapierPhysicsWorld, RapierRigidBody } from '../rapierModule';
import type { Vec3Like } from '../rapierTypes';
import { HullShape, scaledHullPoints } from './hullShapes';
import { addSegmentBodies, DEBRIS_STATE_STRIDE, removeSegmentBodies, removeSegmentBody, setSegmentFloor, type SegmentBodies } from './levelBodies';
import { publishedPlans } from './levelPlans';
import {
  buildPillarFragments,
  MAX_LIVE_PILLAR_FRAGMENTS,
  PILLAR_CRACK_SECONDS,
  PILLAR_FRAGMENT_LIFETIME_S,
  pillarFragmentCount,
} from './pillarBreak';
import { PlanField as P, PlanKind, physicsPlanDigest, planValue, type LevelFloor, type LevelPhysicsPlan } from './planFormat';

/** Segments kept solid behind the furthest one entered: all the treadmill can still hold. */
export const LEVEL_WINDOW_BEHIND = 5;
/** Segments made solid ahead of it: the most the treadmill has always built by then. */
export const LEVEL_WINDOW_AHEAD = 1;

/** How long a knocked-loose board stays in the world. */
const PLANK_DEBRIS_LIFETIME_S = 6;
/** Impulse per m/s given to a board the player knocks out from under itself. */
const PLANK_BREAK_IMPULSE = 4.5;
/** N·s per second nudging debris that has drifted out of the channel back in. */
const DEBRIS_CENTRING = 2.0;

export type LevelEvent =
  | { type: 'plank'; segmentId: number; index: number; point: Vec3Like; speed: number; washout: number }
  | { type: 'pillar'; segmentId: number; index: number; point: Vec3Like; speed: number; fragments: number };

/** A change to the live set, for a mirror of this world (the raft's Rapier worker). */
export type LevelChange =
  | { type: 'add'; plan: LevelPhysicsPlan; floor: LevelFloor | null }
  | { type: 'remove'; segmentId: number }
  | { type: 'floor'; segmentId: number; floor: LevelFloor | null }
  | { type: 'drop'; segmentId: number; index: number };

/** What a breakable or floating record is doing. Absent: intact. */
interface Loose {
  readonly segment: LiveSegment;
  readonly index: number;
  /** Sim seconds since it was hit. */
  age: number;
  point: Vec3Like;
  velocity: Vec3Like;
  speed: number;
}

interface LiveSegment extends SegmentBodies {
  floor: LevelFloor | null;
  /** Records that no longer stand (broken planks, cracking and shattered pillars). */
  readonly broken: Set<number>;
  /** Record index of each debris body, for the per-step channel nudge. */
  readonly debris: number[];
}

export interface LiveFragment {
  readonly body: RapierRigidBody;
  readonly scale: Vec3Like;
  age: number;
}

/** A player body that touched a breakable record this step. */
interface Hit {
  segment: LiveSegment;
  index: number;
  player: TrackedPlayer;
  /** Collider handles of the two. */
  breakable: number;
  other: number;
}

interface TrackedPlayer {
  readonly body: RapierRigidBody;
  velocity: Vec3Like;
}

const ZERO = { x: 0, y: 0, z: 0 };

export class LevelPhysicsWorld {
  /** Breaks since the last drain, oldest first. */
  readonly events: LevelEvent[] = [];
  /** Live pillar fragments, oldest first (the render layer reads their poses). */
  readonly fragments: LiveFragment[] = [];
  /** Plans that landed after their segment was due (0 in any scripted or headless run). */
  lateSegments = 0;

  private readonly live = new Map<number, LiveSegment>();
  private readonly players: TrackedPlayer[] = [];
  /** Collider handle → the breakable record it belongs to. */
  private readonly breakables = new Map<number, { segment: LiveSegment; index: number }>();
  /** This step's hits, refilled per drain. */
  private readonly hits: Hit[] = [];
  private readonly planks: Loose[] = [];
  private readonly cracking: Loose[] = [];
  private readonly listeners = new Set<(change: LevelChange) => void>();
  private front = Number.NEGATIVE_INFINITY;
  /** The highest segment id a sync has already been due. */
  private dueThrough = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly rapier: Rapier,
    private readonly world: RapierPhysicsWorld,
  ) {}

  /** Let `body` break things (the runner, the raft). Returns the release. */
  trackPlayer(body: RapierRigidBody): () => void {
    const entry: TrackedPlayer = { body, velocity: ZERO };
    this.players.push(entry);
    return () => {
      const at = this.players.indexOf(entry);
      if (at >= 0) this.players.splice(at, 1);
    };
  }

  /** Follow the live set; the listener first gets it as it stands. */
  subscribe(listener: (change: LevelChange) => void): () => void {
    for (const segment of this.live.values()) {
      listener({ type: 'add', plan: segment.plan, floor: segment.floor });
      for (const index of segment.broken) listener({ type: 'drop', segmentId: segment.plan.segmentId, index });
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Before the world step: bring the live set up to `segmentIndex`, then age and nudge what moves. */
  beforeStep(segmentIndex: number, dt: number): void {
    this.sync(segmentIndex);
    this.stepCracks(dt);
    this.stepPlanks(dt);
    this.stepFragments(dt);
    this.stepDebris(dt);
    for (const player of this.players) player.velocity = player.body.linvel();
  }

  /** After the world step: the step's contacts, in a fixed order. */
  afterStep(queue: RapierEventQueue): void {
    const { hits } = this;
    queue.drainCollisionEvents((a, b, started) => {
      if (!started) return;
      const breakable = this.breakables.has(a) ? a : b;
      const record = this.breakables.get(breakable);
      if (!record) return;
      const other = breakable === a ? b : a;
      const parent = this.world.getCollider(other)?.parent();
      const player = parent ? this.players.find((p) => p.body.handle === parent.handle) : undefined;
      if (player) hits.push({ ...record, player, breakable, other });
    });
    if (hits.length === 0) return;
    // Sorted: the queue's order follows collider handles, which a restarted world does not repeat.
    hits.sort((p, q) => p.segment.plan.segmentId - q.segment.plan.segmentId || p.index - q.index);
    for (const hit of hits) this.hit(hit);
    hits.length = 0;
  }

  /** Drop every body; the next step rebuilds the window from the published plans (a run reset). */
  reset(): void {
    for (const id of [...this.live.keys()].sort((a, b) => a - b)) this.deactivate(id);
    for (const { body } of this.fragments) this.world.removeRigidBody(body);
    this.fragments.length = 0;
    this.events.length = 0;
    this.front = Number.NEGATIVE_INFINITY;
    this.dueThrough = Number.NEGATIVE_INFINITY;
    this.lateSegments = 0;
  }

  /** Ids of the segments that are solid now, ascending. */
  activeSegments(): number[] {
    return [...this.live.keys()].sort((a, b) => a - b);
  }

  /**
   * Every live debris body's state, `DEBRIS_STATE_STRIDE` floats each (segment id, record index,
   * position, rotation, velocities); null with none afloat. What the raft worker sets its copies to.
   */
  debrisStates(): Float32Array | null {
    let count = 0;
    for (const { debris } of this.live.values()) count += debris.length;
    if (count === 0) return null;
    const out = new Float32Array(count * DEBRIS_STATE_STRIDE);
    let o = 0;
    for (const { plan, debris, bodies } of this.live.values()) {
      for (const index of debris) {
        const body = bodies[index]!;
        const p = body.translation();
        const q = body.rotation();
        const v = body.linvel();
        const w = body.angvel();
        out.set([plan.segmentId, index, p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z, w.x, w.y, w.z], o);
        o += DEBRIS_STATE_STRIDE;
      }
    }
    return out;
  }

  /** Where each live debris body is. */
  eachDebris(visit: (at: { x: number; y: number; z: number }) => void): void {
    for (const { debris, bodies } of this.live.values()) for (const index of debris) visit(bodies[index]!.translation());
  }

  /** Triangles in the live floors (the debug panel's collider cost). */
  floorTriangles(): number {
    let total = 0;
    for (const { plan, floor, floorCollider } of this.live.values()) if (floorCollider) total += (floor ?? plan).indices.length / 3;
    return total;
  }

  /** The live body of record `index`, or null (not active yet, or gone). */
  body(plan: LevelPhysicsPlan, index: number): RapierRigidBody | null {
    const segment = this.live.get(plan.segmentId);
    return segment && this.samePlan(segment.plan, plan) ? (segment.bodies[index] ?? null) : null;
  }

  /** True once record `index` has been taken out of the world by the run (a shattered pillar, a culled plank). */
  isGone(plan: LevelPhysicsPlan, index: number): boolean {
    const segment = this.live.get(plan.segmentId);
    return Boolean(segment && this.samePlan(segment.plan, plan) && segment.broken.has(index) && !segment.bodies[index]);
  }

  /** Sim seconds a pillar has been cracking, or null. */
  crackAge(plan: LevelPhysicsPlan, index: number): number | null {
    return this.cracking.find((c) => c.index === index && this.samePlan(c.segment.plan, plan))?.age ?? null;
  }

  private emit(change: LevelChange): void {
    this.listeners.forEach((listener) => listener(change));
  }

  // --- The live window ----------------------------------------------------

  private samePlan(a: LevelPhysicsPlan, b: LevelPhysicsPlan): boolean {
    return a === b || (a.segmentId === b.segmentId && a.buffer.byteLength === b.buffer.byteLength && digestOf(a) === digestOf(b));
  }

  private sync(segmentIndex: number): void {
    const published = publishedPlans();
    // Forward as the run goes; back only for a respawn that lands behind the window.
    if (segmentIndex > this.front || segmentIndex < this.front - LEVEL_WINDOW_BEHIND) this.front = segmentIndex;
    const first = this.front - LEVEL_WINDOW_BEHIND;
    const last = this.front + LEVEL_WINDOW_AHEAD;
    let replaced: number[] | null = null;
    for (const [id, segment] of this.live) {
      const next = published.get(id);
      // Out of the window, or the id now belongs to another plan (a live forecast change).
      if (id < first || id > last || (next && !this.samePlan(next.plan, segment.plan))) {
        this.deactivate(id);
        (replaced ??= []).push(id);
      }
    }
    for (let id = first; id <= last; id += 1) {
      const next = published.get(id);
      const segment = this.live.get(id);
      if (!next) continue;
      if (!segment) {
        if (id <= this.dueThrough && this.live.size > 0 && !replaced?.includes(id)) this.lateSegments += 1;
        this.activate(next.plan, next.floor);
      } else if (next.floor !== segment.floor) {
        segment.floor = next.floor;
        setSegmentFloor(this.rapier, this.world, segment, next.floor);
        this.emit({ type: 'floor', segmentId: id, floor: next.floor });
      }
    }
    this.dueThrough = Math.max(this.dueThrough, last);
  }

  private activate(plan: LevelPhysicsPlan, floor: LevelFloor | null): void {
    const segment: LiveSegment = { ...addSegmentBodies(this.rapier, this.world, plan, floor), floor, broken: new Set(), debris: [] };
    this.live.set(plan.segmentId, segment);
    segment.bodies.forEach((body, index) => {
      if (!body) return;
      if (planValue(plan, index, P.KIND) === PlanKind.DEBRIS) {
        segment.debris.push(index);
        float(body);
      }
      if (planValue(plan, index, P.BREAK_SPEED) > 0) this.breakables.set(body.collider(0).handle, { segment, index });
    });
    this.emit({ type: 'add', plan, floor });
  }

  private deactivate(id: number): void {
    const segment = this.live.get(id);
    if (!segment) return;
    this.live.delete(id);
    for (const index of segment.debris) {
      const body = segment.bodies[index];
      if (!body) continue;
      unregisterFloatingPlatform(body.handle);
      unregisterFloatingWaterBody(body.handle);
    }
    for (const [handle, record] of this.breakables) if (record.segment === segment) this.breakables.delete(handle);
    for (const list of [this.planks, this.cracking]) {
      for (let i = list.length - 1; i >= 0; i -= 1) if (list[i]!.segment === segment) list.splice(i, 1);
    }
    removeSegmentBodies(this.world, segment);
    this.emit({ type: 'remove', segmentId: id });
  }

  // --- Breaking -----------------------------------------------------------

  private hit(hit: Hit): void {
    const { segment, index, player } = hit;
    const { plan } = segment;
    const { x, y, z } = player.velocity;
    const speed = Math.sqrt(x * x + y * y + z * z);
    if (segment.broken.has(index) || !(speed >= planValue(plan, index, P.BREAK_SPEED))) return;
    segment.broken.add(index);
    this.breakables.delete(hit.breakable);
    const loose: Loose = {
      segment,
      index,
      age: 0,
      point: this.contactPoint(hit.breakable, hit.other) ?? player.body.translation(),
      velocity: { x, y, z },
      speed,
    };
    if (planValue(plan, index, P.KIND) === PlanKind.PILLAR) this.cracking.push(loose);
    else this.breakPlank(loose);
  }

  private contactPoint(breakable: number, other: number): Vec3Like | null {
    let point: Vec3Like | null = null;
    this.world.contactPair(this.world.getCollider(breakable), this.world.getCollider(other), (manifold) => {
      if (!point && manifold.numSolverContacts() > 0) point = manifold.solverContactPoint(0);
    });
    return point;
  }

  /** The board comes loose: the way the player was going, plus a little tumble. */
  private breakPlank(loose: Loose): void {
    const { segment, index, velocity, speed, point } = loose;
    const { segmentId, washout } = segment.plan;
    const body = segment.bodies[index];
    if (body) {
      body.setBodyType(this.rapier.RigidBodyType.Dynamic, true);
      body.applyImpulse({ x: velocity.x * PLANK_BREAK_IMPULSE, y: -PLANK_BREAK_IMPULSE, z: velocity.z * PLANK_BREAK_IMPULSE }, true);
      body.applyTorqueImpulse({ x: velocity.z * 0.4, y: 0, z: -velocity.x * 0.4 }, true);
    }
    this.planks.push(loose);
    this.events.push({ type: 'plank', segmentId, index: planValue(segment.plan, index, P.INDEX), point, speed, washout });
    this.emit({ type: 'drop', segmentId, index });
  }

  private stepPlanks(dt: number): void {
    for (const loose of this.planks) loose.age += dt;
    while (this.planks.length > 0 && this.planks[0]!.age >= PLANK_DEBRIS_LIFETIME_S) {
      const { segment, index } = this.planks.shift()!;
      removeSegmentBody(this.world, segment, index);
    }
  }

  private stepCracks(dt: number): void {
    for (const crack of this.cracking) crack.age += dt;
    while (this.cracking.length > 0 && this.cracking[0]!.age >= PILLAR_CRACK_SECONDS) this.shatter(this.cracking.shift()!);
  }

  private shatter({ segment, index, velocity, speed, point }: Loose): void {
    const { plan } = segment;
    const { segmentId } = plan;
    const v = (field: number): number => planValue(plan, index, field);
    removeSegmentBody(this.world, segment, index);
    const pillar = v(P.INDEX);
    const count = Math.min(pillarFragmentCount(segmentId, pillar), MAX_LIVE_PILLAR_FRAGMENTS - this.fragments.length);
    const flat = Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z);
    const impactDir = flat < 1e-2 ? { x: 0, y: 0, z: -1 } : { x: velocity.x / flat, y: 0, z: velocity.z / flat };
    const fragments = buildPillarFragments({
      center: { x: v(P.PX), y: v(P.PY), z: v(P.PZ) },
      columnScale: { x: v(P.SX), y: v(P.SY), z: v(P.SZ) },
      impactDir,
      seed: segmentId * 1000 + pillar,
      count,
    });
    const { rapier, world } = this;
    for (const { position, rotation, scale, impulse } of fragments) {
      const hull = rapier.ColliderDesc.convexHull(scaledHullPoints(HullShape.ICOSAHEDRON, scale.x, scale.y, scale.z));
      if (!hull) continue;
      const body = world.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(position.x, position.y, position.z)
          .setRotation(rotation)
          .setLinearDamping(0.35)
          .setAngularDamping(0.6),
      );
      world.createCollider(hull.setMass(2.5).setFriction(0.85).setRestitution(0.12), body);
      body.applyImpulse(impulse, true);
      this.fragments.push({ body, scale, age: 0 });
    }
    this.events.push({ type: 'pillar', segmentId, index: pillar, point, speed, fragments: count });
    this.emit({ type: 'drop', segmentId, index });
  }

  private stepFragments(dt: number): void {
    for (const fragment of this.fragments) fragment.age += dt;
    while (this.fragments.length > 0 && this.fragments[0]!.age >= PILLAR_FRAGMENT_LIFETIME_S) {
      this.world.removeRigidBody(this.fragments.shift()!.body);
    }
  }

  // --- Floating debris ----------------------------------------------------

  /** Keep debris in the channel, and put a body whose state has blown up back where it started. */
  private stepDebris(dt: number): void {
    for (const segment of this.live.values()) {
      const { plan } = segment;
      for (const index of segment.debris) {
        const body = segment.bodies[index];
        if (!body) continue;
        const at = body.translation();
        if (!(Number.isFinite(at.x) && Number.isFinite(at.y) && Number.isFinite(at.z))) {
          body.setTranslation(
            { x: planValue(plan, index, P.PX), y: planValue(plan, index, P.PY) + WATER_LEVEL, z: planValue(plan, index, P.PZ) },
            true,
          );
          body.setLinvel(ZERO, true);
          body.setAngvel(ZERO, true);
          continue;
        }
        const dx = planValue(plan, index, P.HOME_X) - at.x;
        const dz = planValue(plan, index, P.HOME_Z) - at.z;
        const distance = Math.sqrt(dx * dx + dz * dz);
        if (distance <= planValue(plan, index, P.HOME_RADIUS)) continue;
        const push = (DEBRIS_CENTRING * dt) / distance;
        body.applyImpulse({ x: dx * push, y: 0, z: dz * push }, true);
      }
    }
  }
}

/** The water's buoyancy and drag act on it, and the runner can ride it. */
function float(body: RapierRigidBody): void {
  const { handle } = body;
  registerFloatingPlatform(handle);
  registerFloatingWaterBody(handle, {
    handle,
    translation: () => body.translation(),
    linvel: () => body.linvel(),
    applyImpulse: (impulse, wake) => body.applyImpulse(impulse, wake),
    volume: FLOATING_OBJECT.DEBRIS_VOLUME,
    dragCoefficient: FLOATING_OBJECT.DRAG_COEFFICIENT,
    frontalArea: FLOATING_OBJECT.DRAG_AREA,
    sideArea: FLOATING_OBJECT.DRAG_AREA * 0.6,
  });
}

// run-state: session — a digest is a pure function of the plan it is keyed by
const digests = new WeakMap<LevelPhysicsPlan, string>();
function digestOf(plan: LevelPhysicsPlan): string {
  let digest = digests.get(plan);
  if (digest === undefined) {
    digest = physicsPlanDigest(plan.buffer);
    digests.set(plan, digest);
  }
  return digest;
}
