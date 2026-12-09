/**
 * terrainTileSample — the tile sampler (#487 D): height, normal and band at
 * (s, lateral) over a `TerrainTile` built by `terrainTile.ts`. Split out of
 * terrainTile.ts as a pure move; see that file for the grid convention.
 */

import type { TerrainProfileId, TerrainTile } from './terrainTile';
import { TerrainProfile } from './terrainTile';
import { clamp01 } from '../math/scalar';

// ---------------------------------------------------------------------------
// The sampler (#487 D): height, normal and band at (s, lateral)
// ---------------------------------------------------------------------------

/**
 * What a point of the tile is. `floor` is inside the wetted channel, `bank`
 * the dry ground beyond it, `wall` dry ground steeper than the profile's wall
 * slope, `rim` the outermost cell of the floor tile and every point of the
 * wall shell, `crown` the underside of a tube fold.
 */
export const TerrainBand = {
  FLOOR: 0,
  BANK: 1,
  WALL: 2,
  RIM: 3,
  CROWN: 4,
} as const;
export type TerrainBandId = (typeof TerrainBand)[keyof typeof TerrainBand];

/** Bit per band, for a category's allowed-band mask. */
export const bandBit = (band: TerrainBandId): number => 1 << band;

/**
 * |∂H/∂x| above which dry ground reads as wall, per profile. The open canyon
 * rises at ~55° and stays "bank" up to there (trees on the lower slope); the
 * slot is sheer almost from the waterline.
 */
export const TERRAIN_WALL_SLOPE: Readonly<Record<TerrainProfileId, number>> = {
  [TerrainProfile.OPEN]: 1.75,
  [TerrainProfile.SLOT]: 1.2,
};

/** Which surface a lateral picks where a tube fold makes the tile double-valued. */
export const TileBranch = {
  /** The lowest surface at that lateral: the floor, or the wall under a fold. */
  FLOOR: 0,
  /** The highest: the fold's underside (band `crown`) where there is one. */
  CROWN: 1,
} as const;
export type TileBranchId = (typeof TileBranch)[keyof typeof TileBranch];

/** Caller-owned sampler output; the sampler writes every field and allocates nothing. */
export interface TileSample {
  /** False when the lateral is outside the tile at that row (nothing else is meaningful). */
  ok: boolean;
  /** Height above the row's path point, the tile's datum (never world Y). */
  y: number;
  /** Unit normal in the tile frame (x across, y up, z along the path, metres). */
  nx: number;
  ny: number;
  nz: number;
  band: TerrainBandId;
  /** True when a fold of the same tile lies above this point (floor branch under a tube). */
  covered: boolean;
  /** Across-tangent of the sampled cell edge (dx, dh), unnormalised. */
  ax: number;
  ay: number;
  /** Along-tangent per metre of path: (dx/dz, dh/dz) at this lateral. */
  bx: number;
  by: number;
}

export function createTileSample(): TileSample {
  return { ok: false, y: 0, nx: 0, ny: 1, nz: 0, band: TerrainBand.FLOOR, covered: false, ax: 1, ay: 0, bx: 0, by: 0 };
}

/** Metres between rows: the UV_V plane is metres downstream. */
function tileCellZ(tile: TerrainTile): number {
  const cols = tile.segmentsX + 1;
  // A tile has at least two rows (segmentsZ ≥ 1), so row 1's first vertex exists.
  const d = tile.uvV[cols]! - tile.uvV[0]!;
  return d > 0 ? d : 1;
}

/**
 * Height, normal and band of the tile at path parameter `s01` (the row
 * parameter: row iz sits at s = iz / segmentsZ) and local lateral `lateral`
 * (the tile's folded x, metres from the row's path point).
 *
 * Bilinear over the grid: the two rows bracketing `s01` are blended column by
 * column, and the blended row is searched for every cell edge whose x spans
 * `lateral`. Above `curl ≈ 2/3` a tube fold makes x non-monotone, so a lateral
 * there crosses the surface twice: `TileBranch.FLOOR` (default) returns the
 * lower crossing and flags `covered`; `TileBranch.CROWN` returns the upper
 * one with band `crown`. At grid nodes the result is the vertex.
 */
export function sampleTile(
  tile: TerrainTile,
  s01: number,
  lateral: number,
  out: TileSample,
  branch: TileBranchId = TileBranch.FLOOR,
): TileSample {
  const { segmentsX, segmentsZ, x, h, bank } = tile;
  const cols = segmentsX + 1;
  const r = clamp01(Number.isFinite(s01) ? s01 : 0) * segmentsZ;
  const iz0 = Math.min(segmentsZ - 1, Math.floor(r));
  const fz = r - iz0;
  const o0 = iz0 * cols;
  const o1 = o0 + cols;

  out.ok = false;
  out.covered = false;
  if (!Number.isFinite(lateral)) return out;

  // Every crossing of `lateral` along the blended row; keep the lowest and the highest.
  let crossings = 0;
  let lastIx = -2;
  let lastA = 0;
  let loIx = -1;
  let loA = 0;
  let loH = Infinity;
  let hiIx = -1;
  let hiA = 0;
  let hiH = -Infinity;
  // 0 ≤ iz0 ≤ segmentsZ − 1, so rows o0 and o1 (and every column ≤ segmentsX in them)
  // are inside the tile's (segmentsX + 1) × (segmentsZ + 1) planes: the reads below are in range.
  const xa0 = x[o0]!;
  const ha0 = h[o0]!;
  let xa = xa0 + (x[o1]! - xa0) * fz;
  let ha = ha0 + (h[o1]! - ha0) * fz;
  for (let ix = 0; ix < segmentsX; ix += 1) {
    const xb0 = x[o0 + ix + 1]!;
    const hb0 = h[o0 + ix + 1]!;
    const xb = xb0 + (x[o1 + ix + 1]! - xb0) * fz;
    const hb = hb0 + (h[o1 + ix + 1]! - hb0) * fz;
    const lo = xa < xb ? xa : xb;
    const hi = xa < xb ? xb : xa;
    if (lateral >= lo && lateral <= hi) {
      const span = xb - xa;
      const a = span !== 0 ? (lateral - xa) / span : 0;
      // A node shared by two edges is one crossing, not two.
      if (!(lastIx === ix - 1 && lastA === 1)) {
        const hc = ha + (hb - ha) * a;
        crossings += 1;
        if (hc < loH) {
          loH = hc;
          loIx = ix;
          loA = a;
        }
        if (hc > hiH) {
          hiH = hc;
          hiIx = ix;
          hiA = a;
        }
      }
      lastIx = ix;
      lastA = a;
    }
    xa = xb;
    ha = hb;
  }
  const upper = branch === TileBranch.CROWN && crossings > 1;
  const bestIx = upper ? hiIx : loIx;
  const bestA = upper ? hiA : loA;
  const bestH = upper ? hiH : loH;
  if (bestIx < 0) return out;

  const i0 = bestIx;
  const i1 = bestIx + 1;
  const a = bestA;
  // Across: the blended cell edge. Along: the column pair's row-to-row change, at `a`.
  // i1 = bestIx + 1 ≤ segmentsX (bestIx came from the loop above).
  const dx0 = x[o1 + i0]! - x[o0 + i0]!;
  const dx1 = x[o1 + i1]! - x[o0 + i1]!;
  const dh0 = h[o1 + i0]! - h[o0 + i0]!;
  const dh1 = h[o1 + i1]! - h[o0 + i1]!;
  const x0 = x[o0 + i0]! + dx0 * fz;
  const x1 = x[o0 + i1]! + dx1 * fz;
  const h0 = h[o0 + i0]! + dh0 * fz;
  const h1 = h[o0 + i1]! + dh1 * fz;
  const cellZ = tileCellZ(tile);
  const ax = x1 - x0;
  const ay = h1 - h0;
  const bx = (dx0 * (1 - a) + dx1 * a) / cellZ;
  const by = (dh0 * (1 - a) + dh1 * a) / cellZ;

  // n = along × across, with along = (bx, by, 1), across = (ax, ay, 0).
  let nx = -ay;
  let ny = ax;
  let nz = bx * ay - by * ax;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;
  // Floor: up, or toward the channel on a vertical face. Crown: down into the tube.
  const flip = upper ? ny > 0 : ny < -1e-9 || (Math.abs(ny) <= 1e-9 && nx * lateral > 0);
  if (flip) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }

  let band: TerrainBandId;
  if (upper) band = TerrainBand.CROWN;
  else if (tile.surface === 'shell' || i0 === 0 || i1 === segmentsX) band = TerrainBand.RIM;
  else {
    const b00 = bank[o0 + i0]!;
    const b01 = bank[o0 + i1]!;
    const b0 = b00 + (bank[o1 + i0]! - b00) * fz;
    const b1 = b01 + (bank[o1 + i1]! - b01) * fz;
    const wet = b0 + (b1 - b0) * a < 0.5;
    if (wet) band = TerrainBand.FLOOR;
    else band = Math.abs(ay) > TERRAIN_WALL_SLOPE[tile.profile] * Math.abs(ax) ? TerrainBand.WALL : TerrainBand.BANK;
  }

  out.ok = true;
  out.y = bestH;
  out.nx = nx;
  out.ny = ny;
  out.nz = nz;
  out.band = band;
  out.covered = !upper && crossings > 1 && hiH > loH;
  out.ax = ax;
  out.ay = ay;
  out.bx = bx;
  out.by = by;
  return out;
}

const bandScratch = createTileSample();

/** The band at (s01, lateral) on the floor branch; `rim` when the lateral is off the tile. */
export function sampleBand(tile: TerrainTile, s01: number, lateral: number): TerrainBandId {
  const s = sampleTile(tile, s01, lateral, bandScratch);
  return s.ok ? s.band : TerrainBand.RIM;
}
