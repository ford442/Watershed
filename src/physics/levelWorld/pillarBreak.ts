/**
 * pillarBreak.ts — what a stone column does when it is hit hard enough: a crack, then
 * fragments. Pure; `LevelPhysicsWorld` turns the fragments into bodies.
 */
import { VEHICLE_TUNING } from '../../constants/vehicleTuning';
import { sinHash } from '../../math/hash';
import { quatFromEuler, type Quat } from '../../math/quat';
import type { Vec3Like } from '../rapierTypes';

/** Sim seconds between the hit and the shatter. */
export const PILLAR_CRACK_SECONDS = 0.15;
/** Sim seconds a fragment stays in the world. */
export const PILLAR_FRAGMENT_LIFETIME_S = 4.0;
/** Live fragments across the whole level. */
export const MAX_LIVE_PILLAR_FRAGMENTS = 30;
const FRAGMENTS_MIN = 6;
const FRAGMENTS_MAX = 10;

export interface PillarFragment {
  position: Vec3Like;
  rotation: Quat;
  scale: Vec3Like;
  impulse: Vec3Like;
}

/** How many fragments pillar `index` of a segment breaks into, before the level-wide cap. */
export function pillarFragmentCount(segmentId: number, index: number): number {
  return FRAGMENTS_MIN + Math.floor((((segmentId * 17 + index * 31) % 100) / 100) * (FRAGMENTS_MAX - FRAGMENTS_MIN + 1));
}

const seededUnit = (seed: number): number => sinHash(seed * 12.9898);

/** Deterministic fragment layout and outward scatter impulses for one pillar. */
export function buildPillarFragments(args: {
  center: Vec3Like;
  columnScale: Vec3Like;
  /** Horizontal unit direction of the hit. */
  impactDir: Vec3Like;
  seed: number;
  count: number;
}): PillarFragment[] {
  const { center, columnScale, impactDir, seed, count } = args;
  const base = VEHICLE_TUNING.pillarCrumble.fragmentImpulse;
  return Array.from({ length: count }, (_, i): PillarFragment => {
    const s = seed + i * 97;
    const angle = (i / count) * Math.PI * 2 + seededUnit(s) * 0.6;
    const radius = 0.25 + seededUnit(s + 3) * 0.55;
    const x = Math.cos(angle) * radius * columnScale.x;
    const y = 0.4 + seededUnit(s + 7) * (columnScale.y * 0.85);
    const z = Math.sin(angle) * radius * columnScale.z;
    const length = Math.sqrt(x * x + y * y + z * z) || 1;
    const push = (base * (0.65 + seededUnit(s + 19) * 0.7)) / length;
    return {
      position: { x: center.x + x, y: center.y + y, z: center.z + z },
      rotation: quatFromEuler(
        seededUnit(s + 29) * Math.PI,
        seededUnit(s + 31) * Math.PI,
        seededUnit(s + 37) * Math.PI,
      ),
      scale: {
        x: (0.22 + seededUnit(s + 11) * 0.18) * columnScale.x * 0.22,
        y: (0.18 + seededUnit(s + 13) * 0.22) * columnScale.y * 0.22,
        z: (0.22 + seededUnit(s + 17) * 0.18) * columnScale.z * 0.22,
      },
      impulse: {
        x: x * push + impactDir.x * base * 0.25,
        y: y * push + impactDir.y * base * 0.25 + base * (0.35 + seededUnit(s + 23) * 0.4),
        z: z * push + impactDir.z * base * 0.25,
      },
    };
  });
}
