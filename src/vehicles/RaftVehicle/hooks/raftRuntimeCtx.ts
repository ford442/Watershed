/**
 * raftRuntimeCtx.ts — the raft runtime's shared types and per-step scratch,
 * split from raftPhysicsRuntime.ts (the step functions) and raftParticles.ts (the spray).
 */
import * as THREE from 'three';
import {
  type BuoyancyState, type PaddleState, type StaminaState, type StunState, type TippingState,
} from '../constants';
import type { PlayerControls } from '../../../input/playerControls';
import type { RapierBody } from '../../../physics/rapierTypes';
import type { Rng } from '../../../math/random';


/** Seed of a raft's particle stream (#503 A): draws are reproducible run to run. */
export const RAFT_RNG_SEED = 0x6e0183eb;

// Per-step scratch (#503 B).
// run-state: scratch — written before every read, inside one call
// Heading first (#617 A): with three's default XYZ order a level raft turned past 90° from −Z
// decomposes to x = z = π, which the tipping check read as capsized and reset.
export const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
// run-state: scratch — written before every read, inside one call
export const _quat = new THREE.Quaternion();
// run-state: scratch — written before every read, inside one call
export const _forward = new THREE.Vector3();
// run-state: scratch — written before every read, inside one call
export const _right = new THREE.Vector3();
// run-state: scratch — written before every read, inside one call
export const _velocity = new THREE.Vector3();
// run-state: scratch — written before every read, inside one call
export const _offset = new THREE.Vector3();
export const IDENTITY_ROTATION = { x: 0, y: 0, z: 0, w: 1 } as const;

/** The body's rotation as a THREE quaternion (scratch — use before the next call). */
export function bodyQuaternion(body: RapierBody): THREE.Quaternion {
  const r = body.rotation();
  return _quat.set(r.x, r.y, r.z, r.w);
}

/** A hull more than this fraction under the surface is floating (survival `inWater`). */
export const FLOATING_SUBMERGED_RATIO = 0.1;

export type RaftImpulse = [number, number, number];

/**
 * A particle the step spawns (the shape of `components/particlePool`'s
 * `ParticleSpawn`; the sim may not import a component). The host passes its
 * pools; a headless run passes a sink that drops them.
 */
export interface RaftParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  size: number;
  gravity?: number;
  r?: number;
  g?: number;
  b?: number;
}

export interface RaftParticleSink {
  spawn(p: RaftParticle): void;
}

/** A sink that draws nothing (a headless run). */
export const NO_RAFT_PARTICLES: RaftParticleSink = { spawn: () => undefined };

export interface RaftPhysicsRuntimeDeps {
  buoyancyState: { current: BuoyancyState };
  tippingState: { current: TippingState };
  paddleState: { current: PaddleState };
  staminaState: { current: StaminaState };
  stunState: { current: StunState };
  forwardBiasTimer: { current: number };
  /** Paddle foam and the stern/contact shed spray (ParticlePoolMesh draws the host's). */
  foamParticles: RaftParticleSink;
  shedParticles: RaftParticleSink;
  controls: { getControls: () => PlayerControls };
  stepWorkerProxy: (body: RapierBody, delta: number, impulses?: RaftImpulse[]) => void;
  /** The run's biome (`ctx.game`): the delta's calm water tips and wobbles less. Default: never calm. */
  currentBiome?: () => string;
  /**
   * The staged water level over the raft — the datum the hull's buoyancy reads
   * (vehicleWaterDatum.ts); null where no water covers it. Injectable for tests.
   */
  sampleWaterLevel?: () => number | null;
}

/**
 * One raft's runtime state, shared by the step functions below: the injected
 * deps, the water datum it samples, and the survival paddle multipliers.
 */
export interface RaftRuntimeCtx {
  deps: RaftPhysicsRuntimeDeps;
  sampleWaterLevel: () => number | null;
  /** Paddle-economy multipliers from the last survival tick (1 = unaffected). */
  paddleModifiers: { cost: number; regen: number };
  currentBiome: () => string;
  /** This raft's particle stream (reseeded by `resetStream`). */
  random: Rng;
}
