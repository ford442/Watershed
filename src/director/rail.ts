/**
 * rail.ts — an authored camera rail: keyframes on the ghost timeline, joined
 * by a Catmull-Rom spline (position and look target; FOV eases linearly).
 *
 * Keyframes are world poses: a replay is the same run frame for frame, so a
 * keyframe placed at 12.4 s frames the same moment on every export.
 */
import type { CameraPose, RailKeyframe } from './directorTypes';

/** Keyframes in time order; NaN-free and at most one per millisecond. */
export function normalizeRail(keyframes: readonly RailKeyframe[]): RailKeyframe[] {
  const finite = keyframes.filter(
    (k) =>
      Number.isFinite(k.tMs) &&
      Number.isFinite(k.fov) &&
      k.position.every(Number.isFinite) &&
      k.target.every(Number.isFinite),
  );
  finite.sort((a, b) => a.tMs - b.tMs);
  const out: RailKeyframe[] = [];
  for (const k of finite) {
    const last = out[out.length - 1];
    if (last && Math.round(last.tMs) === Math.round(k.tMs)) out[out.length - 1] = k;
    else out.push(k);
  }
  return out;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (2 * p1 + (p2 - p0) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (3 * p1 - p0 - 3 * p2 + p3) * u3);
}

/**
 * The rail's pose at `tMs` into `out` (held at the first / last keyframe
 * outside them); false with no keyframes. `keyframes` must be normalized.
 */
export function sampleRail(keyframes: readonly RailKeyframe[], tMs: number, out: CameraPose): boolean {
  const n = keyframes.length;
  if (n === 0) return false;
  let i = 0;
  while (i + 1 < n && keyframes[i + 1].tMs <= tMs) i += 1;
  const k1 = keyframes[i];
  const k2 = keyframes[Math.min(i + 1, n - 1)];
  const span = k2.tMs - k1.tMs;
  const u = span > 0 ? Math.min(Math.max((tMs - k1.tMs) / span, 0), 1) : 0;
  const k0 = keyframes[Math.max(i - 1, 0)];
  const k3 = keyframes[Math.min(i + 2, n - 1)];
  const at = (axis: 0 | 1 | 2, key: 'position' | 'target') =>
    catmullRom(k0[key][axis], k1[key][axis], k2[key][axis], k3[key][axis], u);
  out.position.x = at(0, 'position');
  out.position.y = at(1, 'position');
  out.position.z = at(2, 'position');
  out.target.x = at(0, 'target');
  out.target.y = at(1, 'target');
  out.target.z = at(2, 'target');
  out.fov = k1.fov + (k2.fov - k1.fov) * u;
  return true;
}
