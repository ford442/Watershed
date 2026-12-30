/**
 * The guessed height, above the path point, of an authored decoration placed with
 * `snap: false` (#487 D) — and so of a launch shelf, which sits where its slab is drawn.
 */
export function legacyAuthoredY(
  kind: 'rocks' | 'trees',
  localX: number,
  localZ: number,
  canyonWidth: number,
  bankStart: number,
): number {
  const normalizedDist = Math.abs(localX) / (canyonWidth * 0.45);
  let yH = Math.pow(Math.max(0, normalizedDist), 2.5) * 12;
  if (kind === 'trees') {
    yH += Math.sin(localZ * 0.15) * Math.cos(localX * 0.3) * 1.5;
    if (yH > 25) yH = 25;
    return yH - 0.5;
  }
  if (Math.abs(localX) < bankStart + 2) yH *= 0.1;
  return yH;
}
