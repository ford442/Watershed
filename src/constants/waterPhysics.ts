/**
 * waterPhysics.ts — the raft's buoyancy / drag / tipping constants (#503 E).
 *
 * In constants/, not vehicles/RaftVehicle/, because the water-force bridge
 * (systems/water) and the physics worker config (physics/) read them too, and
 * neither may import vehicles/. No absolute water level: the surface a raft
 * floats on is the staged sheet over it (vehicleWaterDatum.ts).
 */
import { PHYSICS, RAFT } from './game';

/**
 * What the raft's rigid body weighs: the hull and deck cuboids (raftHull.ts) at Rapier's default
 * density 1, 2.568 kg — on the page's main-thread body, the Rapier worker's and the headless
 * harness's alike. (`<RigidBody mass={150}>` never reached Rapier: @react-three/rapier strips it.)
 */
const RAFT_DECK_VOLUME = RAFT.WIDTH * 0.8 * 0.2 * RAFT.LENGTH * 0.8;
const RAFT_BODY_MASS = RAFT.WIDTH * RAFT.HEIGHT * RAFT.LENGTH + RAFT_DECK_VOLUME;
/** The gravity forces.cpp's buoyancy is written for (m/s²). */
const MODEL_GRAVITY = 9.80665;

export const WATER_PHYSICS = {
  RAFT_HEIGHT: RAFT.HEIGHT,
  RAFT_WIDTH: RAFT.WIDTH,
  RAFT_LENGTH: RAFT.LENGTH,
  RAFT_VOLUME: RAFT.VOLUME,
  RAFT_MASS: RAFT.MASS,
  RAFT_BODY_MASS,
  /**
   * Water force (N) → impulse on the raft's body. forces.cpp computes buoyancy and drag for the
   * modelled raft (`RAFT_MASS` kg of `RAFT_VOLUME` m³); the body that takes them weighs
   * `RAFT_BODY_MASS`, so the force is scaled by the mass ratio and the body gets the modelled raft's
   * acceleration. Buoyancy is written for real gravity (`MODEL_GRAVITY`) while the game falls at
   * `PHYSICS.GRAVITY`, so the scale also carries the gravity ratio: without it the hull floats
   * twice as deep as forces.cpp meant. At the generic `WATER_FORCE_IMPULSE_SCALE` (0.001) buoyancy
   * lost to gravity and the hull sat on the riverbed (#617 A).
   */
  RAFT_WATER_IMPULSE_SCALE: (RAFT_BODY_MASS / RAFT.MASS) * (Math.abs(PHYSICS.GRAVITY) / MODEL_GRAVITY),

  BUOYANCY_MAX_FORCE: RAFT.BUOYANCY_MAX_FORCE,
  DRAG_COEFFICIENT: RAFT.DRAG_COEFFICIENT,
  DRAG_AREA_FRONT: RAFT.DRAG_AREA_FRONT,
  DRAG_AREA_SIDE: RAFT.DRAG_AREA_SIDE,

  TURBULENCE_FREQ: RAFT.TURBULENCE_FREQ,
  TURBULENCE_AMP: RAFT.TURBULENCE_AMP,
  TIP_THRESHOLD_SPEED: RAFT.TIP_THRESHOLD_SPEED,
  TIP_SUBMERGE_THRESHOLD: RAFT.TIP_SUBMERGE_THRESHOLD,
  TIP_FORCE_MAGNITUDE: RAFT.TIP_FORCE_MAGNITUDE,
  CALM_TIP_SCALE: RAFT.CALM_TIP_SCALE,
  CALM_TURBULENCE_SCALE: RAFT.CALM_TURBULENCE_SCALE,
  CALM_TIP_THRESHOLD_SPEED: RAFT.CALM_TIP_THRESHOLD_SPEED,
  ROTATION_DAMPING: RAFT.ROTATION_DAMPING,
  HEAVE_DAMPING: RAFT.HEAVE_DAMPING,
  LINEAR_DAMPING: RAFT.LINEAR_DAMPING,
  ANGULAR_DAMPING: RAFT.ANGULAR_DAMPING,
};
