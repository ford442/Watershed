/**
 * floodLine.ts — how far the water reaches across the river, row by row (#658 B).
 *
 * The preview's SWE field is a grid whose rows are lines of constant Z, which is also what a
 * cross-section of a river segment is (segmentFrame.ts). So on each row the wet reach is the run
 * of wet cells around the centreline, out to where the depth falls to `FLOOD_WET_DEPTH` (between
 * cells: interpolated). The **flood line** is the widest that reach has been since the last
 * `reset()` — the high-water mark a dam release or a flash flood leaves, and, with nothing
 * released, the river's own edge. An edit resets it, so it always describes the river as drawn.
 *
 * Pure: arrays in, arrays out. No three, no worker, no store.
 */

/** Depth (m) at which a cell counts as wet. The solver keeps a film on cells it has drained. */
export const FLOOD_WET_DEPTH = 0.05;
/** Cells either side of the centreline searched for the channel when the centre itself is dry. */
const CENTRE_SEARCH = 6;

/** One frame of the field. η and bed are over the still sheet's datum, as SweSim holds them. */
export interface FloodField {
  h: ArrayLike<number>;
  b: ArrayLike<number>;
  width: number;
  height: number;
  /** Still depth over a zero bed (m). */
  stillDepth: number;
  /** A bed this high is the canyon wall, or no river at all: never part of the reach, however high the stage. */
  bankBed: number;
}

export interface FloodWidths {
  /** Mean wet width (cells) over the rows asked for, now. */
  now: number;
  /** Mean width of the flood line (cells) over the same rows. */
  peak: number;
  /** Rows with water in them. */
  rows: number;
}

export class FloodLine {
  readonly height: number;
  /** This frame's edges, in cell coordinates; NaN on a dry row. */
  readonly nowLeft: Float32Array;
  readonly nowRight: Float32Array;
  /** The flood line's edges, in cell coordinates; NaN on a row that has never been wet. */
  readonly left: Float32Array;
  readonly right: Float32Array;
  /** Highest η (m) seen on each row's reach: where the line is drawn. */
  readonly eta: Float32Array;

  constructor(height: number) {
    this.height = height;
    this.nowLeft = new Float32Array(height).fill(NaN);
    this.nowRight = new Float32Array(height).fill(NaN);
    this.left = new Float32Array(height).fill(NaN);
    this.right = new Float32Array(height).fill(NaN);
    this.eta = new Float32Array(height).fill(NaN);
  }

  /** Forget the high water: the river changed, or a new flood starts. */
  reset(): void {
    this.nowLeft.fill(NaN);
    this.nowRight.fill(NaN);
    this.left.fill(NaN);
    this.right.fill(NaN);
    this.eta.fill(NaN);
  }

  /** Read a frame. `centre[row]` is the centreline's column (fractional), NaN where no segment is. */
  update(field: FloodField, centre: ArrayLike<number>): void {
    const { h, b, width, stillDepth, bankBed } = field;
    const rows = Math.min(this.height, field.height);
    for (let row = 0; row < rows; row += 1) {
      this.nowLeft[row] = NaN;
      this.nowRight[row] = NaN;
      const c = centre[row]!;
      if (!Number.isFinite(c)) continue;
      const at = row * width;
      const depth = (x: number) => (b[at + x]! >= bankBed ? 0 : stillDepth + h[at + x]! - b[at + x]!);
      const start = wetCellNear(depth, Math.round(c), width);
      if (start < 0) continue;

      let lo = start;
      while (lo > 0 && depth(lo - 1) > FLOOD_WET_DEPTH) lo -= 1;
      let hi = start;
      while (hi < width - 1 && depth(hi + 1) > FLOOD_WET_DEPTH) hi += 1;
      const left = lo > 0 ? lo - crossing(depth(lo), depth(lo - 1)) : 0;
      const right = hi < width - 1 ? hi + crossing(depth(hi), depth(hi + 1)) : width - 1;
      this.nowLeft[row] = left;
      this.nowRight[row] = right;
      if (!(this.left[row]! <= left)) this.left[row] = left;
      if (!(this.right[row]! >= right)) this.right[row] = right;
      let top = -Infinity;
      for (let x = lo; x <= hi; x += 1) top = Math.max(top, h[at + x]!);
      if (!(this.eta[row]! >= top)) this.eta[row] = top;
    }
  }

  /** Mean widths over rows [from, to] (the selected segment's), rows with no water left out. */
  widths(from: number, to: number): FloodWidths {
    let now = 0;
    let peak = 0;
    let rows = 0;
    for (let row = Math.max(0, from); row <= Math.min(this.height - 1, to); row += 1) {
      const p = this.right[row]! - this.left[row]!;
      if (!Number.isFinite(p)) continue;
      const n = this.nowRight[row]! - this.nowLeft[row]!;
      peak += p;
      now += Number.isFinite(n) ? n : 0;
      rows += 1;
    }
    return rows === 0 ? { now: 0, peak: 0, rows: 0 } : { now: now / rows, peak: peak / rows, rows };
  }
}

/** The wet cell nearest `centre` within the search reach, or -1. */
function wetCellNear(depth: (x: number) => number, centre: number, width: number): number {
  for (let d = 0; d <= CENTRE_SEARCH; d += 1) {
    const l = centre - d;
    const r = centre + d;
    if (l >= 0 && l < width && depth(l) > FLOOD_WET_DEPTH) return l;
    if (r >= 0 && r < width && depth(r) > FLOOD_WET_DEPTH) return r;
  }
  return -1;
}

/** Fraction of a cell from the last wet cell to where the depth crosses the threshold. */
function crossing(wet: number, dry: number): number {
  const span = wet - dry;
  return span > 1e-6 ? Math.min(1, Math.max(0, (wet - FLOOD_WET_DEPTH) / span)) : 0;
}
