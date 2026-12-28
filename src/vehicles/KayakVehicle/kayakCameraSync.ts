/**
 * kayakCameraSync.ts — a low chase camera over the kayak's stern (#659 B).
 *
 * The view leans mostly downstream and a little with the bow, so an eddy turn shows the turn
 * without swinging the camera round to look upstream. Gameplay reads the camera (the treadmill),
 * so the page and a headless run both call this once a frame. A peel-out widens the view for a
 * moment, through the player's FOV-kick comfort setting (reduced motion turns it off).
 */
import * as THREE from 'three';
import type { ComfortEffective } from '../../systems/settings/comfort';
import type { RapierBody } from '../../physics/rapierTypes';
import type { KayakRunState } from './kayakState';

export const KAYAK_CAMERA = {
  BACK: 4.4,
  UP: 2,
  /** Looks at a point this far ahead of the hull. */
  AHEAD: 2.5,
  /** How much the view follows the bow rather than downstream (−Z). */
  HEADING_SHARE: 0.35,
  LERP: 0.12,
  HEADING_LERP: 0.06,
  /** Extra FOV per m/s of speed, up to SPEED_KICK_MAX (deg). */
  SPEED_KICK: 1.4,
  SPEED_KICK_MAX: 9,
  /** A peel-out's extra FOV (deg), and how fast it goes (share kept per frame). */
  PEEL_KICK: 9,
  PEEL_KEEP: 0.965,
  FOV_LERP: 0.1,
  /** Share of the hull's edge the view rolls with. */
  ROLL_SHARE: 0.12,
  CUT_DISTANCE: 150,
} as const;

export interface KayakCameraState {
  fov: number;
  /** Smoothed view direction (XZ). */
  dx: number;
  dz: number;
  peels: number;
  peelKick: number;
}

export function createKayakCameraState(): KayakCameraState {
  return { fov: 75, dx: 0, dz: -1, peels: 0, peelKick: 0 };
}

// run-state: scratch — written before every read, inside one call
const target = new THREE.Vector3();

/** `kayak` is the run's state while aboard; null follows the body alone (the swimmer). */
export function syncKayakCamera(
  camera: THREE.Camera,
  body: RapierBody,
  state: KayakCameraState,
  kayak: Readonly<KayakRunState> | null,
  comfort: Readonly<ComfortEffective>,
): void {
  const c = KAYAK_CAMERA;
  const pos = body.translation();
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return;
  const vel = body.linvel();
  const q = body.rotation();
  // The swimmer's rotations are locked: its "bow" is downstream.
  const fx = -2 * (q.x * q.z + q.w * q.y);
  const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
  const wantX = fx * c.HEADING_SHARE;
  const wantZ = -(1 - c.HEADING_SHARE) + fz * c.HEADING_SHARE;
  const wantLen = Math.hypot(wantX, wantZ) || 1;
  state.dx += (wantX / wantLen - state.dx) * c.HEADING_LERP;
  state.dz += (wantZ / wantLen - state.dz) * c.HEADING_LERP;
  const len = Math.hypot(state.dx, state.dz) || 1;
  const dx = state.dx / len;
  const dz = state.dz / len;

  target.set(pos.x - dx * c.BACK, pos.y + c.UP, pos.z - dz * c.BACK);
  camera.position.lerp(target, camera.position.distanceTo(target) > c.CUT_DISTANCE ? 1 : c.LERP);
  camera.lookAt(pos.x + dx * c.AHEAD, pos.y + 0.3, pos.z + dz * c.AHEAD);
  if (kayak && !comfort.reducedMotion) camera.rotateZ(-kayak.edge * c.ROLL_SHARE);

  if (kayak && kayak.peels !== state.peels) {
    if (kayak.peels > state.peels) state.peelKick = c.PEEL_KICK;
    state.peels = kayak.peels;
  }
  const speed = Math.hypot(vel.x, vel.z);
  const kick = Math.min(c.SPEED_KICK_MAX, speed * c.SPEED_KICK) + state.peelKick;
  state.peelKick *= c.PEEL_KEEP;
  state.fov += (comfort.fovBase + kick * comfort.fovKick - state.fov) * c.FOV_LERP;
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.fov = state.fov;
    camera.updateProjectionMatrix();
  }
}
