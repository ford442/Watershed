/**
 * kayakWater.ts — the river on the kayak's keel (#659 B.1).
 *
 * Each step, at seven points along the keel (kayakHull.ts): the water's velocity there, against
 * the point's own, split into along-the-keel and across it, and put through the water-force
 * kernel of `computeWaterForcesBatch` (forces.cpp) — two rows a point, so grip can be slick along
 * the hull and firm across it. It is the kernel's TypeScript twin, held to the C++ by the parity
 * tests: the page's `watershed_native` lives in the sim worker, the hull has to step on this
 * thread, and the page and a headless run have to compute the same numbers (the C++ one is float). The forces go back into the body at the points, so a difference in the water
 * between bow and stern is a turning moment and nothing else: eddy turns, peel-outs and ferry
 * angles are the solver's field acting on the hull, not rules.
 *
 * Why in the kayak's own step and not the water-force bridge: the bridge samples one point under a
 * hull and, with the sim worker, lands its answer a frame or more later. Here the page and a
 * headless run compute the same numbers on the same step, so a kayak `.wsrun` verifies.
 */
import { PHYSICS } from '../../constants/game';
import type { NativeWaterForceConfig } from '../../systems/water/wasmAbi';
import { calculateWaterForceFallback } from '../../systems/water/waterForceFallback';
import type { KeelPoint } from './kayakHull';
import { KAYAK_WATER } from './kayakTuning';

/** The kernel's model hull: 1 m² fully facing the flow one way, none the other; drag 1. */
const LONG_CONFIG: NativeWaterForceConfig = {
  flowSpeed: 0,
  waterLevel: 0,
  raftMass: 1,
  raftVolume: 1,
  dragCoefficient: 1,
  frontalArea: 1,
  sideArea: 0,
  timeSeconds: 0,
  turbulenceStrength: 0,
  turbulenceFrequency: 0,
};
const LAT_CONFIG: NativeWaterForceConfig = { ...LONG_CONFIG, frontalArea: 0, sideArea: 1 };

/** What the kernel returns per (m/s)² for a fully submerged row: forces.cpp's flow + drag terms. */
export const KERNEL_LONG = 1000;
export const KERNEL_LAT = 675;

/** The water as the hull reads it (SimContext.water, the bathymetry's sheet, the segment's flow). */
export interface KayakWaterSamplers {
  /** The solver's velocity at (x, z) into `out`; false outside its window. */
  flowAt(x: number, z: number, out: { u: number; w: number }): boolean;
  /** The solver's stage (m above still) at (x, z), or null. */
  stageAt(x: number, z: number): number | null;
  /** The still-water sheet's y at (x, z), or null off the river. */
  sheetAt(x: number, z: number): number | null;
}

export interface KayakHullMotion {
  /** Centre of the hull. */
  x: number;
  y: number;
  z: number;
  /** The water surface's rise per metre of +x and +z under the hull: the hull lies on it. */
  slopeX: number;
  slopeZ: number;
  /** Unit forward in the XZ plane (hull −z). */
  fx: number;
  fz: number;
  vx: number;
  vz: number;
  /** Yaw rate (rad/s), about +y. */
  wy: number;
  /** The paddler's edge, −1…1. */
  edge: number;
  /** The authored current (m/s) where the solver has no field. */
  authoredU: number;
  authoredW: number;
}

/** One point's result: the velocity change it gives the hull, at its place. */
export interface KeelImpulse {
  x: number;
  z: number;
  /** Δ(momentum / mass): world XZ (m/s). */
  dvx: number;
  dvz: number;
}

export interface KayakWaterResult {
  impulses: KeelImpulse[];
  /** Upward acceleration from buoyancy (m/s²). */
  lift: number;
  /** Share of the hull's weight that has water under it (0 = airborne). */
  wet: number;
  /** Mean water velocity relative to the hull, across it (m/s, right positive). */
  across: number;
  /** The same, bow minus stern. */
  shear: number;
  /** Mean water speed under the hull (m/s). */
  waterSpeed: number;
  /** Mean water velocity (world XZ, m/s). */
  waterU: number;
  waterW: number;
}

export interface KayakWaterKernel {
  step(motion: Readonly<KayakHullMotion>, keel: readonly KeelPoint[], water: KayakWaterSamplers, dt: number): KayakWaterResult;
}

export function createKayakWaterKernel(points: number): KayakWaterKernel {
  const flow = { u: 0, w: 0 };
  const result: KayakWaterResult = {
    impulses: Array.from({ length: points }, () => ({ x: 0, z: 0, dvx: 0, dvz: 0 })),
    lift: 0,
    wet: 0,
    across: 0,
    shear: 0,
    waterSpeed: 0,
    waterU: 0,
    waterW: 0,
  };
  const relLong = new Float64Array(points);
  const relLat = new Float64Array(points);
  const height = new Float64Array(points);
  const sample = { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, flowDirection: { x: 0, z: 1 } };
  const DRY_HEIGHT = 10;

  const fillRow = (i: number, x: number, z: number, along: boolean, rel: number) => {
    sample.position.x = x;
    sample.position.y = height[i]!;
    sample.position.z = z;
    // The kernel takes water minus body: with no current of its own, the body's velocity is −rel.
    sample.velocity.x = along ? 0 : -rel;
    sample.velocity.z = along ? -rel : 0;
    sample.flowDirection.x = along ? 0 : 1;
    sample.flowDirection.z = along ? 1 : 0;
  };

  return {
    step(m, keel, water, dt) {
      const rx = -m.fz;
      const rz = m.fx;
      let u = 0;
      let w = 0;
      for (let i = 0; i < points; i += 1) {
        const p = keel[i]!;
        const dx = -m.fx * p.z + rx * p.x;
        const dz = -m.fz * p.z + rz * p.x;
        const out = result.impulses[i]!;
        out.x = m.x + dx;
        out.z = m.z + dz;
        const sheet = water.sheetAt(out.x, out.z);
        // The body stays level; the hull it stands for pitches and rolls with the surface.
        const hullY = m.y + m.slopeX * dx + m.slopeZ * dz;
        height[i] = sheet === null ? DRY_HEIGHT : hullY - (sheet + (water.stageAt(out.x, out.z) ?? 0));
        let wu = m.authoredU;
        let ww = m.authoredW;
        if (water.flowAt(out.x, out.z, flow)) {
          wu = flow.u * KAYAK_WATER.CURRENT_GAIN;
          ww = flow.w * KAYAK_WATER.CURRENT_GAIN;
        }
        u += wu * p.lift;
        w += ww * p.lift;
        // Against the point's own velocity: the hull's, plus its spin about +y.
        const ru = wu - (m.vx + m.wy * dz);
        const rw = ww - (m.vz - m.wy * dx);
        relLong[i] = ru * m.fx + rw * m.fz;
        relLat[i] = ru * rx + rw * rz;
      }

      let lift = 0;
      let wet = 0;
      let across = 0;
      let bow = 0;
      let stern = 0;
      let bowShare = 0;
      let sternShare = 0;
      const edge = Math.abs(m.edge);
      const gravity = Math.abs(PHYSICS.GRAVITY);
      for (let i = 0; i < points; i += 1) {
        const p = keel[i]!;
        const at = result.impulses[i]!;
        fillRow(i, at.x, at.z, true, relLong[i]!);
        const along = calculateWaterForceFallback(sample, LONG_CONFIG);
        fillRow(i, at.x, at.z, false, relLat[i]!);
        const alongForce = along.forceZ;
        const ratio = along.submergedRatio;
        const acrossForce = calculateWaterForceFallback(sample, LAT_CONFIG).forceX;
        const immersion = Math.min(KAYAK_WATER.MAX_LIFT, ratio / KAYAK_WATER.FLOAT_RATIO);
        lift += gravity * p.lift * immersion;
        const grip = p.grip * Math.min(1, immersion);
        if (ratio > 0) wet += p.lift;

        // Kernel force (N, per m² and per unit drag, scaled by immersion) → velocity change.
        const perRatio = ratio > 0 ? 1 / ratio : 0;
        const quadLong = alongForce * perRatio / KERNEL_LONG;
        const quadLat = acrossForce * perRatio / KERNEL_LAT;
        const latScale = 1 + KAYAK_WATER.EDGE_GRIP * edge;
        const dvLong = clampToward(
          (quadLong * KAYAK_WATER.LONG_GRIP + relLong[i]! * KAYAK_WATER.LONG_GRIP_LINEAR) * grip * dt,
          relLong[i]! * grip,
        );
        const dvLat = clampToward(
          (quadLat * KAYAK_WATER.LAT_GRIP + relLat[i]! * KAYAK_WATER.LAT_GRIP_LINEAR) * latScale * grip * dt,
          relLat[i]! * grip,
        );
        const out = result.impulses[i]!;
        out.dvx = m.fx * dvLong + rx * dvLat;
        out.dvz = m.fz * dvLong + rz * dvLat;

        across += relLat[i]! * p.lift;
        if (p.z < 0) {
          bow += relLat[i]! * p.lift;
          bowShare += p.lift;
        } else if (p.z > 0) {
          stern += relLat[i]! * p.lift;
          sternShare += p.lift;
        }
      }
      // The spin's own share of bow minus stern is not the water's: take it out.
      const spin = bowShare > 0 && sternShare > 0 ? spinAcross(keel, m.wy) : 0;
      result.lift = lift;
      result.wet = wet;
      result.across = across;
      result.shear = bowShare > 0 && sternShare > 0 ? bow / bowShare - stern / sternShare - spin : 0;
      result.waterU = u;
      result.waterW = w;
      result.waterSpeed = Math.hypot(u, w);
      return result;
    },
  };
}

/** `dv`, never past `rel`: a stiff grip over one step must not throw the hull the other way. */
function clampToward(dv: number, rel: number): number {
  if (!Number.isFinite(dv)) return 0;
  return Math.abs(dv) > Math.abs(rel) ? rel : dv;
}

/**
 * Bow-minus-stern of the across-velocity that the hull's own spin makes. A point at keel place z
 * sits −z ahead; spinning at +wy (nose to the left) moves it left, so the still water reads
 * rightward there: relLat = −wy·z.
 */
function spinAcross(keel: readonly KeelPoint[], wy: number): number {
  let bow = 0;
  let stern = 0;
  let bowShare = 0;
  let sternShare = 0;
  for (const p of keel) {
    if (p.z < 0) {
      bow += -wy * p.z * p.lift;
      bowShare += p.lift;
    } else if (p.z > 0) {
      stern += -wy * p.z * p.lift;
      sternShare += p.lift;
    }
  }
  return bow / bowShare - stern / sternShare;
}
