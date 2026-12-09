import * as THREE from 'three';
import { getActiveGameplayProfile } from '../../../systems/gameplay/activeGameplayProfile';
import { MOVEMENT } from '../../../constants/game';
import type { SimGameView } from '../../../sim/core/simGame';
import {
  RAYCAST_DISTANCE,
  GROUND_RAY_MIN_TOI,
  RUNNER_GROUND_RAY_ORIGIN_Y_OFFSET,
  SLOPE_RANGES,
  NEAR_MISS_SPEED_THRESHOLD,
  NEAR_MISS_RAY_LENGTH,
  NEAR_MISS_TOI_MIN,
  NEAR_MISS_TOI_MAX,
} from '../constants';
import { hasActiveLaunch, recordLaunchWallContact } from '../../../systems/score/LaunchScoringSession';
import { gameEvents } from '../../../systems/events/GameEvents';
import {
  bodyUserData,
  type RapierBody,
  type RapierNamespace,
  type RapierRay,
  type RapierRayHit,
  type RapierWorldQueries,
  type Vec3Like,
} from '../../../physics/rapierTypes';
import type { CollisionTracker } from '../../../systems/vehicle/VehicleSystem';
import type { RunnerPhysicsState } from './runnerPhysicsState';

// Per-step scratch (#503 B): these helpers run inside useFrame every physics
// step, where `new` is invisible to @react-three/no-new-in-loop.
// run-state: scratch — written before every read, inside one call
const _velocityDelta = new THREE.Vector3();
// run-state: scratch — written before every read, inside one call
const _contactPoint = new THREE.Vector3();
// run-state: scratch — written before every read, inside one call
const _forwardDir = new THREE.Vector3();
// run-state: scratch — written before every read, inside one call
const _rightDir = new THREE.Vector3();
// run-state: scratch — written before every read, inside one call
const _sideDir = new THREE.Vector3();
// run-state: cache — scratch rays per Rapier namespace
const scratchRays = new WeakMap<object, RapierRay>();

/**
 * The one reusable Rapier `Ray` per Rapier namespace, set to origin `o` and
 * direction `d`. A Rapier ray is plain JS data read during `castRay`; callers
 * cast with it immediately and never keep (or free) it.
 */
export function scratchRay(
  rapier: Pick<RapierNamespace, 'Ray'>,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
): RapierRay {
  let ray = scratchRays.get(rapier);
  if (!ray) {
    ray = new rapier.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    scratchRays.set(rapier, ray);
  }
  ray.origin.x = ox;
  ray.origin.y = oy;
  ray.origin.z = oz;
  ray.dir.x = dx;
  ray.dir.y = dy;
  ray.dir.z = dz;
  return ray;
}

/** The scratch ray straight down from `pos` + the capsule-top clearance (no double arguments). */
export function scratchDownRay(rapier: Pick<RapierNamespace, 'Ray'>, pos: Vec3Like): RapierRay {
  const ray = scratchRay(rapier, 0, 0, 0, 0, -1, 0);
  ray.origin.x = pos.x;
  ray.origin.y = pos.y + RUNNER_GROUND_RAY_ORIGIN_Y_OFFSET;
  ray.origin.z = pos.z;
  return ray;
}

export function getRayTimeOfImpact(hit: RapierRayHit | null | undefined): number | null {
  if (!hit) return null;
  const toi = typeof hit.timeOfImpact === 'function' ? hit.timeOfImpact() : hit.timeOfImpact;
  return typeof toi === 'number' && Number.isFinite(toi) ? toi : null;
}

/** Downward ground ray that excludes the player's rigid body (avoids capsule self-hit at TOI 0). */
export function castPlayerGroundRay(
  world: RapierWorldQueries,
  rapier: Pick<RapierNamespace, 'Ray'>,
  body: unknown,
  origin: { x: number; y: number; z: number },
  maxDist: number = RAYCAST_DISTANCE,
): { hit: RapierRayHit | null; toi: number | null } {
  const ray = scratchRay(rapier, origin.x, origin.y, origin.z, 0, -1, 0);
  const hit = body
    ? world.castRay(ray, maxDist, true, undefined, undefined, undefined, body)
    : world.castRay(ray, maxDist, true);
  return { hit, toi: getRayTimeOfImpact(hit) };
}

export function isTerrainGroundHit(toi: number | null): boolean {
  return toi !== null && toi >= GROUND_RAY_MIN_TOI && toi <= RAYCAST_DISTANCE;
}

type SlopeArgs = {
  body: RapierBody;
  world: RapierWorldQueries;
  rapier: Pick<RapierNamespace, 'Ray'>;
  slopeState: RunnerPhysicsState['slopeState'];
  /** The body's translation this step, when the caller already has it. */
  pos?: Vec3Like;
};

/**
 * The surface pitch under the runner (degrees, ±60) into
 * `slopeState.current.sampledAngle`, with the bank angle and ground normal. No
 * return value on purpose: a double returned from (or passed into) a call V8 does not
 * inline is boxed into a fresh heap number, so the step's hot path keeps its
 * numbers in fields (#521 D).
 */
export function sampleSlope({
  body,
  world,
  rapier,
  slopeState,
  pos: posArg,
}: SlopeArgs): void {
  const slope = slopeState.current;
  if (!body || !world) {
    slope.sampledAngle = 0;
    return;
  }
  const pos = posArg ?? body.translation();

  // Primary path: use castRayAndGetNormal to obtain the true trimesh face normal.
  // This gives accurate per-triangle surface orientation on the canyon walls and U-banks,
  // which the height-gradient fallback cannot capture for near-vertical faces.
  // Note: castRayAndGetNormal exists in rapier3d-compat 0.19+ but @react-three/rapier's
  // TypeScript types may not declare it, hence the optional member on RapierWorldQueries.
  const centerNormalRay = scratchDownRay(rapier, pos);
  const normalHit = world.castRayAndGetNormal
    ? world.castRayAndGetNormal(
        centerNormalRay,
        RAYCAST_DISTANCE,
        true,
        undefined,
        undefined,
        undefined,
        body,
      )
    : null;

  const normalToi = getRayTimeOfImpact(normalHit);
  if (normalHit && isTerrainGroundHit(normalToi)) {
    const n: Vec3Like = normalHit.normal ?? (normalHit as unknown as Vec3Like);
    const nLen = Math.sqrt(n.x * n.x + n.y * n.y + n.z * n.z);
    if (nLen > 0.001) {
      const ln = slope.lastGroundNormal;
      ln.x = n.x / nLen;
      ln.y = n.y / nLen;
      ln.z = n.z / nLen;
    }
    normalHit.free?.();

    const gn = slopeState.current.lastGroundNormal;
    // Bank angle: atan2(gn.x, gn.y) gives the lateral tilt of the surface normal.
    // Positive = normal leans toward +X (left wall tilts toward player from right side),
    // negative = normal leans toward -X.
    slopeState.current.bankAngle = (Math.atan2(gn.x, gn.y) * 180) / Math.PI;
    // Pitch angle: forward/back slope; keep existing sign convention (negative = downhill forward)
    const pitchAngleRad = Math.atan2(-gn.z, gn.y);
    const angleDeg = (pitchAngleRad * 180) / Math.PI;
    slope.sampledAngle = Math.max(-60, Math.min(60, angleDeg));
    return;
  }

  // Fallback: five-point height-gradient sampling when castRayAndGetNormal unavailable.
  // A separate function: a closure over this frame's locals here would make
  // V8 allocate a context object on every call, fallback or not.
  sampleSlopeFromHeights(slope, body, world, rapier, pos);
}

/** Ground height at `pos` + (offsetX, offsetZ), or null off the terrain. */
function groundHeightAt(
  world: RapierWorldQueries,
  rapier: Pick<RapierNamespace, 'Ray'>,
  body: RapierBody,
  pos: Vec3Like,
  offsetX: number,
  offsetZ: number,
): number | null {
  const originY = pos.y + RUNNER_GROUND_RAY_ORIGIN_Y_OFFSET;
  const ray = scratchRay(rapier, pos.x + offsetX, originY, pos.z + offsetZ, 0, -1, 0);
  const hit = world.castRay(ray, RAYCAST_DISTANCE, true, undefined, undefined, undefined, body);
  const toi = getRayTimeOfImpact(hit);
  if (hit && typeof hit.free === 'function') hit.free();
  if (!isTerrainGroundHit(toi)) return null;
  return originY - toi!;
}

/** The height-gradient slope / bank / normal, for a world without castRayAndGetNormal. */
function sampleSlopeFromHeights(
  slope: RunnerPhysicsState['slopeState']['current'],
  body: RapierBody,
  world: RapierWorldQueries,
  rapier: Pick<RapierNamespace, 'Ray'>,
  pos: Vec3Like,
): void {
  const sampleDist = 0.5;
  const hCenter = groundHeightAt(world, rapier, body, pos, 0, 0);
  const hForward = groundHeightAt(world, rapier, body, pos, 0, -sampleDist);
  const hBack = groundHeightAt(world, rapier, body, pos, 0, sampleDist);

  if (hCenter === null) {
    slope.sampledAngle = 0;
    return;
  }

  const hLeft = groundHeightAt(world, rapier, body, pos, -sampleDist, 0);
  const hRight = groundHeightAt(world, rapier, body, pos, sampleDist, 0);

  let slopeZ = 0;
  let samples = 0;

  if (hForward !== null) {
    slopeZ += (hForward - hCenter) / sampleDist;
    samples++;
  }
  if (hBack !== null) {
    slopeZ += (hCenter - hBack) / sampleDist;
    samples++;
  }

  if (samples === 0) {
    slope.sampledAngle = 0;
    return;
  }

  slopeZ /= samples;

  let slopeX = 0;
  let samplesX = 0;
  if (hLeft !== null) { slopeX += (hLeft - hCenter) / sampleDist; samplesX++; }
  if (hRight !== null) { slopeX += (hCenter - hRight) / sampleDist; samplesX++; }
  if (samplesX > 0) slopeX /= samplesX;

  // Store bank angle from height gradient
  slope.bankAngle = (Math.atan(slopeX) * 180) / Math.PI;

  const nx = -slopeX;
  const ny = 1.0;
  const nz = -slopeZ;
  const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (nLen > 0.001) {
    slope.lastGroundNormal.set(nx / nLen, ny / nLen, nz / nLen);
  }

  const angleRad = Math.atan(slopeZ);
  const angleDeg = (angleRad * 180) / Math.PI;
  slope.sampledAngle = Math.max(-60, Math.min(60, angleDeg));
}

export function calculateSlopeMultiplier(angle: number): number {
  if (Math.abs(angle) <= SLOPE_RANGES.FLAT.max) {
    return SLOPE_RANGES.FLAT.multiplier;
  }

  if (angle > SLOPE_RANGES.FLAT.max && angle <= SLOPE_RANGES.GENTLE_DOWNSLOPE.max) {
    const t = (angle - SLOPE_RANGES.GENTLE_DOWNSLOPE.min) /
              (SLOPE_RANGES.GENTLE_DOWNSLOPE.max - SLOPE_RANGES.GENTLE_DOWNSLOPE.min);
    return THREE.MathUtils.lerp(
      SLOPE_RANGES.GENTLE_DOWNSLOPE.minMult,
      SLOPE_RANGES.GENTLE_DOWNSLOPE.maxMult,
      t
    );
  }

  if (angle > SLOPE_RANGES.GENTLE_DOWNSLOPE.max) {
    return SLOPE_RANGES.STEEP_DOWNSLOPE.multiplier;
  }

  if (angle < 0 && angle >= SLOPE_RANGES.UPSLOPE.min) {
    const t = Math.abs(angle) / Math.abs(SLOPE_RANGES.UPSLOPE.min);
    return THREE.MathUtils.lerp(
      SLOPE_RANGES.UPSLOPE.maxMult,
      SLOPE_RANGES.UPSLOPE.minMult,
      t
    );
  }

  if (angle < SLOPE_RANGES.UPSLOPE.min) {
    return SLOPE_RANGES.STEEP_UPSLOPE.multiplier;
  }

  return 1.0;
}

export interface DodgeAndCollisionArgs {
  /** The run's state (ctx.game, #556 A): the dodge latch is written here. */
  game: SimGameView;
  dodgeState: RunnerPhysicsState['dodgeState'];
  dodgeJustPressed: boolean;
  isGrounded: boolean;
  camera: THREE.Camera;
  leftward: boolean;
  rightward: boolean;
  backward: boolean;
  dt: number;
  body: RapierBody;
  pos: Vec3Like;
  vel: Vec3Like;
  prevFrame: RunnerPhysicsState['prevFrame'];
  vehicle: CollisionTracker;
  debugState: RunnerPhysicsState['debugState'];
  now: number;
  applyImpulseWithDebugTracking: (tag: string, impulse: Vec3Like) => void;
  rapier: Pick<RapierNamespace, 'Ray'>;
  world: RapierWorldQueries;
}

type DodgeData = RunnerPhysicsState['dodgeState']['current'];

/** The dodge state machine, then impact detection (the order is the behaviour). */
export function handleDodgeAndCollision(args: DodgeAndCollisionArgs) {
  tickDodgeStateMachine(args);
  detectRunnerImpact(args);
}

/** === DODGE STATE MACHINE (Goal 2) === */
function tickDodgeStateMachine(args: DodgeAndCollisionArgs): void {
  const ds = args.dodgeState.current;
  switch (ds.state) {
    case 'ready': {
      if (args.dodgeJustPressed && args.isGrounded) {
        startDodge(args, ds);
      }
      break;
    }

    case 'dodging': {
      tickDodging(args, ds);
      break;
    }

    case 'cooldown': {
      ds.timer -= args.dt;
      if (ds.timer <= 0) {
        ds.state = 'ready';
      }
      break;
    }
  }
}

/** 'ready' → 'dodging': pick the direction from input, impulse, i-frames, feedback. */
function startDodge(args: DodgeAndCollisionArgs, ds: DodgeData): void {
  const { camera, leftward, rightward, backward, body, applyImpulseWithDebugTracking } = args;
  ds.state = 'dodging';
  ds.timer = MOVEMENT.DODGE_DURATION;
  ds.nearMissAwarded = false;

  // Determine dodge direction from input
  const forwardDir = camera.getWorldDirection(_forwardDir);
  forwardDir.y = 0;
  forwardDir.normalize();
  const rightDir = _rightDir.crossVectors(forwardDir, camera.up).normalize();

  ds.direction.set(0, 0, 0);
  if (leftward) {
    ds.direction.sub(rightDir);
  } else if (rightward) {
    ds.direction.add(rightDir);
  } else if (backward) {
    ds.direction.sub(forwardDir);
  } else {
    ds.direction.add(forwardDir);
  }
  if (ds.direction.lengthSq() < 0.001) {
    ds.direction.copy(rightDir); // Default dodge right
  }
  ds.direction.normalize();

  // Apply dodge impulse
  applyImpulseWithDebugTracking('dodge', {
    x: ds.direction.x * MOVEMENT.DODGE_FORCE,
    y: 2.0, // Slight upward lift
    z: ds.direction.z * MOVEMENT.DODGE_FORCE
  });

  // I-frames: temporarily disable collision with obstacles (not ground)
  // We achieve this by applying a collision group mask if supported
  // Rapier has no simple collision-group toggle on a RigidBody ref, so
  // other systems read this flag. Set in place: the object also holds
  // the physics step's boot latches.
  bodyUserData(body)['isDodging'] = true;

  gameEvents.emit('vehicle-dodge', undefined);
  gameEvents.emit('vehicle-shake', { vehicle: 'runner', intensity: 0.3, duration: 0.15 });

  args.game.setIsDodging(true);
}

/** A near-miss ray to one side of the dodge (`sign` ±1): a wall inside the near-miss band. */
function nearMissSide(
  rapier: Pick<RapierNamespace, 'Ray'>,
  world: RapierWorldQueries,
  pos: Vec3Like,
  sideDir: THREE.Vector3,
  sign: number,
): boolean {
  const ray = scratchRay(rapier, pos.x, pos.y + 0.6, pos.z, sideDir.x * sign, 0, sideDir.z * sign);
  const hit = world.castRay(ray, NEAR_MISS_RAY_LENGTH, true);
  const toi = getRayTimeOfImpact(hit);
  hit?.free?.();
  return toi !== null && toi >= NEAR_MISS_TOI_MIN && toi <= NEAR_MISS_TOI_MAX;
}

/** 'dodging': the near-miss award, then the dodge timer into cooldown. */
function tickDodging(args: DodgeAndCollisionArgs, ds: DodgeData): void {
  const { vel, pos, rapier, world, dt, body } = args;
  const dodgeSpeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
  if (!ds.nearMissAwarded && dodgeSpeed >= NEAR_MISS_SPEED_THRESHOLD) {
    const sideDir = _sideDir.set(-ds.direction.z, 0, ds.direction.x);
    if (sideDir.lengthSq() > 0.001) {
      sideDir.normalize();
      if (nearMissSide(rapier, world, pos, sideDir, 1) || nearMissSide(rapier, world, pos, sideDir, -1)) {
        ds.nearMissAwarded = true;
        gameEvents.emit('player-near-miss', { speed: dodgeSpeed });
      }
    }
  }

  ds.timer -= dt;
  if (ds.timer <= 0) {
    ds.state = 'cooldown';
    ds.timer = MOVEMENT.DODGE_COOLDOWN;
    bodyUserData(body)['isDodging'] = false;
    args.game.setIsDodging(false);
  }
}

/** === COLLISION DETECTION === a sudden velocity change while airborne is an impact. */
function detectRunnerImpact(args: DodgeAndCollisionArgs): void {
  const { dodgeState, isGrounded, dt, pos, vel, prevFrame, vehicle, debugState, now } = args;
  const ds = dodgeState.current;
  // Check for sudden velocity changes indicating collision
  const prevVelocity = prevFrame.current.velocity;
  const velocityDelta = _velocityDelta.set(vel.x - prevVelocity.x, vel.y - prevVelocity.y, vel.z - prevVelocity.z);
  const impactForce = velocityDelta.length() / dt;

  // Detect high-impact collision (skip if dodging with i-frames)
  const isDodging = ds.state === 'dodging' && ds.timer > (MOVEMENT.DODGE_DURATION - MOVEMENT.DODGE_I_FRAMES);
  if (impactForce > 8 && !isGrounded && !isDodging) {
    if (hasActiveLaunch()) {
      recordLaunchWallContact();
    }
    const material = getActiveGameplayProfile().surface;
    const contactPoint = _contactPoint.set(pos.x, pos.y - 0.5, pos.z);

    vehicle.processCollision(material, impactForce, contactPoint);

    // Add visual particles for high impact
    if (vehicle.isHighImpact(impactForce)) {
      gameEvents.emit('vehicle-impact', {
        vehicle: 'runner',
        material,
        point: contactPoint,
        intensity: Math.min(1, impactForce / 20),
      });
      debugState.current.recentContacts.push({
        at: now,
        point: { x: contactPoint.x, y: contactPoint.y, z: contactPoint.z },
      });
    }
  }
}
