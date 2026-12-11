/**
 * photoFly.ts — Photo mode's camera integrator (E.1), pure: yaw / pitch, a move
 * vector in the camera's frame, and the delta of the frame it runs on.
 */

export interface FlyPose {
  x: number;
  y: number;
  z: number;
  /** Radians about +Y; 0 looks down −Z (downstream). */
  yaw: number;
  /** Radians, +up; held inside ±PITCH_LIMIT. */
  pitch: number;
}

export interface FlyInput {
  /** Strafe right (+) / left (−), −1…1. */
  right: number;
  /** Forward (+) / back (−), −1…1. */
  forward: number;
  /** Rise (+) / sink (−), −1…1. */
  up: number;
  /** Look deltas this frame, radians (right and down positive, as a mouse). */
  lookYaw: number;
  lookPitch: number;
  /** Hold-to-hurry multiplier (1 normal). */
  boost: number;
}

export const FLY_SPEED = 6; // m/s
export const PITCH_LIMIT = Math.PI / 2 - 0.05;

export function stepFly(pose: FlyPose, input: FlyInput, dt: number): void {
  pose.yaw -= input.lookYaw;
  pose.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pose.pitch - input.lookPitch));
  const speed = FLY_SPEED * input.boost * dt;
  const sin = Math.sin(pose.yaw);
  const cos = Math.cos(pose.yaw);
  // Forward is horizontal-plane (so the camera does not dive with the pitch); Q/E is the vertical axis.
  pose.x += (-sin * input.forward + cos * input.right) * speed;
  pose.z += (-cos * input.forward - sin * input.right) * speed;
  pose.y += input.up * speed;
}

/** Yaw / pitch looking along (dx, dy, dz). */
export function poseLooking(x: number, y: number, z: number, dx: number, dy: number, dz: number): FlyPose {
  const h = Math.hypot(dx, dz);
  return { x, y, z, yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, h) };
}
