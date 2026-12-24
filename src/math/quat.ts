/**
 * quat.ts — the quaternion helpers the three-free layers need (terrain, physics, sim worker).
 */

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** The quaternion of an XYZ Euler: `THREE.Quaternion.setFromEuler` with the default order. */
export function quatFromEuler(ex: number, ey: number, ez: number): Quat {
  const c1 = Math.cos(ex / 2);
  const c2 = Math.cos(ey / 2);
  const c3 = Math.cos(ez / 2);
  const s1 = Math.sin(ex / 2);
  const s2 = Math.sin(ey / 2);
  const s3 = Math.sin(ez / 2);
  return {
    x: s1 * c2 * c3 + c1 * s2 * s3,
    y: c1 * s2 * c3 - s1 * c2 * s3,
    z: c1 * c2 * s3 + s1 * s2 * c3,
    w: c1 * c2 * c3 - s1 * s2 * s3,
  };
}
