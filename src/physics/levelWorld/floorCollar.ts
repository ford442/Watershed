/**
 * floorCollar.ts — the ramp around a floor's upstream edge (#657).
 *
 * Neighbouring segments do not always have the same cross-section at the seam: a glacial tube
 * starts at its full fold inside a wide open bank, a flat lumber bed runs into a narrower V. Whatever
 * the next floor does not cover is a hole, and a runner on the bank slid past the tube's mouth, or
 * under the lip, and out of the world. The collar is the first row extruded outward from the channel
 * and back upstream along the river's own slope. Where the two rows match it lies outside the previous
 * floor (under its bed, beyond its walls); where they do not, it is what the runner meets: a ramp up
 * the lip, a funnel into the tube.
 */

/** Metres of collar around an open profile: more than any lip two open profiles leave. */
export const COLLAR_OPEN = 2;
/** Around a folded tube, whose rim stands clear of the bank it opens from. */
export const COLLAR_TUBE = 8;

/**
 * `vertices` / `indices` of a row-major grid mesh (`planeGrid`: upstream row first), with the collar
 * appended. The grid's own vertices keep their places.
 */
export function withFloorCollar(vertices: ArrayLike<number>, indices: ArrayLike<number>): { vertices: Float32Array; indices: Uint32Array } {
  const base = { vertices: Float32Array.from(vertices), indices: Uint32Array.from(indices) };
  if (indices.length < 6) return base;
  // The first cell is {0, 1, cols, cols + 1}, in the mesh's winding.
  const cell = Array.from({ length: 6 }, (_, k) => indices[k]!);
  const cols = Math.max(...cell) - 1;
  const count = vertices.length / 3;
  if (cols < 2 || count < cols * 2) return base;
  const at = (i: number, axis: number): number => vertices[i * 3 + axis]!;

  // Back upstream, down to the slope of the bed, by the middle of the first two rows. A horizontal
  // collar would cut through the inside of a tube that drops at 60°.
  const mid = cols >> 1;
  let ux = at(mid, 0) - at(mid + cols, 0);
  let uy = at(mid, 1) - at(mid + cols, 1);
  let uz = at(mid, 2) - at(mid + cols, 2);
  const ul = Math.sqrt(ux * ux + uy * uy + uz * uz);
  if (!(ul > 1e-6)) return base;
  ux /= ul;
  uy /= ul;
  uz /= ul;

  let folded = false;
  for (let c = 0; c + 1 < cols; c += 1) if (at(c + 1, 0) < at(c, 0)) folded = true;
  const depth = folded ? COLLAR_TUBE : COLLAR_OPEN;

  const out = new Float32Array(vertices.length + cols * 3);
  out.set(base.vertices);
  for (let c = 0; c < cols; c += 1) {
    // The row runs left to right along the bed, so outward is the tangent turned clockwise: down
    // from the bed, sideways from a wall, up from a tube's roof.
    const prev = Math.max(0, c - 1);
    const next = Math.min(cols - 1, c + 1);
    const tx = at(next, 0) - at(prev, 0);
    const ty = at(next, 1) - at(prev, 1);
    const tl = Math.sqrt(tx * tx + ty * ty) || 1;
    out.set(
      [at(c, 0) + (ty / tl + ux) * depth, at(c, 1) + (uy - tx / tl) * depth, at(c, 2) + uz * depth],
      (count + c) * 3,
    );
  }
  const faces = new Uint32Array(indices.length + (cols - 1) * 6);
  faces.set(base.indices);
  for (let c = 0; c + 1 < cols; c += 1) {
    faces.set(cell.map((i) => (i < cols ? count + c + i : c + i - cols)), indices.length + c * 6);
  }
  return { vertices: out, indices: faces };
}
