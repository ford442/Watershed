/**
 * planFormat.ts — the `LevelPhysicsPlan` wire format (#657 A).
 *
 * One segment's physics as data: the floor trimesh and a flat table of bodies
 * (rocks, logs, slot boulders, trestle planks, floating debris, pillars) with
 * everything needed to create them. Built once from the segment's tile and
 * placement buffer (`planBuilder.ts`), on the sim worker or on the main thread,
 * byte for byte the same; applied by one `LevelPhysicsWorld` in the page, in the
 * raft's Rapier worker and in a headless run.
 *
 * Buffer layout (one ArrayBuffer, so it transfers as one):
 *
 *   header   Uint32 × 8   [MAGIC, VERSION, segmentId, bodyCount, stride,
 *                          vertexFloats, indexCount, 0]
 *   floor    Float32 × 4  [friction, restitution, trestle washout, 0]
 *   bodies   Float32 × stride × bodyCount   (`PlanField`)
 *   vertices Float32 × vertexFloats         (floor trimesh; none = open floor)
 *   indices  Uint32 × indexCount
 *
 * Three-free and React-free; imports nothing outside `math/`-level helpers.
 */

export const PLAN_MAGIC = 0x57504859; // 'WPHY'
export const PLAN_VERSION = 1;
export const PLAN_HEADER_WORDS = 8;
export const PLAN_FLOOR_FLOATS = 4;
const PLAN_BODIES_OFFSET = (PLAN_HEADER_WORDS + PLAN_FLOOR_FLOATS) * 4;

/** Record field offsets. */
export const PlanField = {
  KIND: 0,
  SHAPE: 1,
  MOTION: 2,
  PX: 3,
  PY: 4,
  PZ: 5,
  QX: 6,
  QY: 7,
  QZ: 8,
  QW: 9,
  /** Half extents (box) or the scale of the canonical point set (hull). */
  SX: 10,
  SY: 11,
  SZ: 12,
  /** `HullShape` id; 0 for a box. */
  HULL: 13,
  FRICTION: 14,
  RESTITUTION: 15,
  /** kg; 0 = Rapier's own mass from the collider's volume. */
  MASS: 16,
  LINEAR_DAMPING: 17,
  ANGULAR_DAMPING: 18,
  /** Player speed (m/s) at which the body breaks; 0 = never. */
  BREAK_SPEED: 19,
  /** Stable index within the kind (plank index, pillar index, …). */
  INDEX: 20,
  /** Per-kind variant: `DebrisKind` for debris, the column variant for pillars. */
  VARIANT: 21,
  /** Debris: the path point (x, z) it is nudged back to, and how far out it may drift. */
  HOME_X: 22,
  HOME_Z: 23,
  HOME_RADIUS: 24,
} as const;
export const PLAN_STRIDE = 25;

/** What a body is: which render kind draws it and which rules it follows. */
export const PlanKind = {
  ROCK: 1,
  LOG: 2,
  BOULDER: 3,
  PLANK: 4,
  DEBRIS: 5,
  PILLAR: 6,
} as const;
export type PlanKindId = (typeof PlanKind)[keyof typeof PlanKind];

export const PlanShape = { BOX: 0, HULL: 1 } as const;
export const PlanMotion = { FIXED: 0, DYNAMIC: 1, KINEMATIC: 2 } as const;

/** Floating debris variants, in the order the type roll picks them. */
export const DEBRIS_KINDS = ['log', 'tire', 'boat', 'debris'] as const;

/** One body, as the builder writes it. */
export interface PlanBody {
  kind: PlanKindId;
  shape: (typeof PlanShape)[keyof typeof PlanShape];
  motion: (typeof PlanMotion)[keyof typeof PlanMotion];
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number; w: number };
  size: { x: number; y: number; z: number };
  hull?: number;
  friction: number;
  restitution: number;
  mass?: number;
  linearDamping?: number;
  angularDamping?: number;
  breakSpeed?: number;
  index: number;
  variant?: number;
  home?: { x: number; z: number; radius: number };
}

export interface PlanFloor {
  friction: number;
  restitution: number;
  /** Null: the segment has no floor (an open-floor gap). */
  vertices: Float32Array | null;
  indices: Uint16Array | Uint32Array | null;
}

/** A floor trimesh that replaces a plan's own: the hull as the river has left it (#487 E). */
export interface LevelFloor {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

/** A segment's collision hull as a floor (the index widened to what Rapier takes); null without one. */
export function hullFloor(
  hull: { attributes: Record<string, { array: Float32Array }>; index: Uint16Array | Uint32Array | null } | null,
): LevelFloor | null {
  const vertices = hull?.attributes['position']?.array;
  if (!vertices || !hull?.index) return null;
  return { vertices, indices: hull.index instanceof Uint32Array ? hull.index : Uint32Array.from(hull.index) };
}

/** Views over a plan's buffer. */
export interface LevelPhysicsPlan {
  readonly buffer: ArrayBuffer;
  readonly segmentId: number;
  readonly bodyCount: number;
  readonly bodies: Float32Array;
  readonly floorFriction: number;
  readonly floorRestitution: number;
  /** Trestle washout at the launch hour, 0–1 (reported by `trestleBreak`). */
  readonly washout: number;
  /** Empty when the segment has no floor. */
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

const finite = (n: number): boolean => Number.isFinite(n);

function bodyIsFinite(b: PlanBody): boolean {
  const { position: p, rotation: q, size: s } = b;
  return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z].every(finite);
}

/** Pack a segment's physics. A body with a non-finite pose or size is dropped (Rapier panics on one). */
export function packPlan(segmentId: number, floor: PlanFloor, washout: number, bodies: readonly PlanBody[]): ArrayBuffer {
  const kept = bodies.filter(bodyIsFinite);
  const vertices = floor.vertices && floor.indices ? floor.vertices : null;
  const indices = vertices ? floor.indices : null;
  const vertexFloats = vertices?.length ?? 0;
  const indexCount = indices?.length ?? 0;
  const bodyFloats = kept.length * PLAN_STRIDE;
  const buffer = new ArrayBuffer(PLAN_BODIES_OFFSET + (bodyFloats + vertexFloats + indexCount) * 4);
  new Uint32Array(buffer, 0, PLAN_HEADER_WORDS).set([
    PLAN_MAGIC,
    PLAN_VERSION,
    segmentId >>> 0,
    kept.length,
    PLAN_STRIDE,
    vertexFloats,
    indexCount,
    0,
  ]);
  new Float32Array(buffer, PLAN_HEADER_WORDS * 4, PLAN_FLOOR_FLOATS).set([floor.friction, floor.restitution, washout, 0]);
  const out = new Float32Array(buffer, PLAN_BODIES_OFFSET, bodyFloats);
  kept.forEach((b, i) => {
    out.set(
      [
        b.kind, b.shape, b.motion,
        b.position.x, b.position.y, b.position.z,
        b.rotation.x, b.rotation.y, b.rotation.z, b.rotation.w,
        b.size.x, b.size.y, b.size.z,
        b.hull ?? 0,
        b.friction, b.restitution, b.mass ?? 0, b.linearDamping ?? 0, b.angularDamping ?? 0,
        b.breakSpeed ?? 0, b.index, b.variant ?? 0,
        b.home?.x ?? 0, b.home?.z ?? 0, b.home?.radius ?? 0,
      ],
      i * PLAN_STRIDE,
    );
  });
  if (vertices && indices) {
    new Float32Array(buffer, PLAN_BODIES_OFFSET + bodyFloats * 4, vertexFloats).set(vertices);
    new Uint32Array(buffer, PLAN_BODIES_OFFSET + (bodyFloats + vertexFloats) * 4, indexCount).set(indices);
  }
  return buffer;
}

/** Views over a plan buffer, or null when it is not one. */
export function readPlan(buffer: ArrayBuffer | null | undefined): LevelPhysicsPlan | null {
  if (!buffer || buffer.byteLength < PLAN_BODIES_OFFSET) return null;
  const [magic, version, id, count, stride, vertexFloats, indexCount] = new Uint32Array(buffer, 0, PLAN_HEADER_WORDS) as unknown as [
    number, number, number, number, number, number, number,
  ];
  if (magic !== PLAN_MAGIC || version !== PLAN_VERSION || stride !== PLAN_STRIDE) return null;
  const bodyFloats = count * PLAN_STRIDE;
  if (buffer.byteLength !== PLAN_BODIES_OFFSET + (bodyFloats + vertexFloats + indexCount) * 4) return null;
  const [friction, restitution, washout] = new Float32Array(buffer, PLAN_HEADER_WORDS * 4, PLAN_FLOOR_FLOATS) as unknown as [
    number, number, number,
  ];
  return {
    buffer,
    segmentId: id | 0,
    bodyCount: count,
    bodies: new Float32Array(buffer, PLAN_BODIES_OFFSET, bodyFloats),
    floorFriction: friction,
    floorRestitution: restitution,
    washout,
    vertices: new Float32Array(buffer, PLAN_BODIES_OFFSET + bodyFloats * 4, vertexFloats),
    indices: new Uint32Array(buffer, PLAN_BODIES_OFFSET + (bodyFloats + vertexFloats) * 4, indexCount),
  };
}

/** One field of body `i`. The caller keeps `i` below `plan.bodyCount`. */
export function planValue(plan: Pick<LevelPhysicsPlan, 'bodies'>, i: number, field: number): number {
  return plan.bodies[i * PLAN_STRIDE + field]!;
}

/** Bodies of one kind, in record order. */
export function planBodiesOfKind(plan: LevelPhysicsPlan, kind: PlanKindId): number[] {
  const out: number[] = [];
  for (let i = 0; i < plan.bodyCount; i += 1) if (planValue(plan, i, PlanField.KIND) === kind) out.push(i);
  return out;
}

/** 8-hex FNV-1a over the plan's bytes: equal digests = the same bodies in every world. */
export function physicsPlanDigest(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) hash = Math.imul(hash ^ bytes[i]!, 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Transfer list for a plan buffer. */
export function planTransferables(buffer: ArrayBuffer | null | undefined): ArrayBuffer[] {
  return buffer ? [buffer] : [];
}
