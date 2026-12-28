/**
 * sweStageProbe — the live SWE stage η at a world XZ, for gameplay that reads the water (#522 A).
 *
 * The SWE host names its window each frame (`setSweStageWindow`, sweHost.ts,
 * next to the checksum grid); SimCore's context exposes `sampleSweStage` as
 * `ctx.water.stageAt`, so a hazard trigger reads the same field the hull and
 * the mesh do. On the `wasm-worker` backend the fields are the main-thread
 * mirror of the worker's last frame — one frame behind, in frame order, so a
 * replay reads the same numbers on the same step.
 *
 * A point outside the window (or no field at all: SWE is off at Low quality)
 * is `null`, never an edge cell's clamped value: a hazard 40 m downstream must
 * not read the stage at the window's lip as its own.
 */
import { bilinear, SWE_DRY_DEPTH } from './sampleSWEFlow';
import { SWE_MEAN_DEPTH } from './sweQuality';
import { defineRunState } from '../../sim/core/runScope';

/** The fields a stage or flow read needs; any SweSim satisfies it. */
interface SweStageFields {
  readonly h: Float32Array;
  /** Velocity and bed, for the flow a hull reads (the host's window always has them). */
  readonly u?: Float32Array;
  readonly w?: Float32Array;
  readonly b?: Float32Array;
  readonly width: number;
  readonly height: number;
  readonly dx: number;
}

/** One reused record: the host writes it every frame, so no per-frame object. */
const stageState = defineRunState('swe-stage-window', () => ({
  stageWindow: { fields: null as SweStageFields | null, originX: 0, originZ: 0 },
}));

/** The SWE host's window this frame (null when the field is off or gone). */
export function setSweStageWindow(fields: SweStageFields | null, originX = 0, originZ = 0): void {
  const sw = stageState();
  sw.stageWindow.fields = fields;
  sw.stageWindow.originX = originX;
  sw.stageWindow.originZ = originZ;
}

/** η (m above still water) at world (x, z), or null outside the window / with no field. */
export function sampleSweStage(x: number, z: number): number | null {
  const sw = stageState();
  const f = sw.stageWindow.fields;
  if (!f || f.width <= 0 || f.height <= 0 || !(f.dx > 0) || f.h.length < f.width * f.height) return null;
  const gx = (x - sw.stageWindow.originX) / f.dx;
  const gz = (z - sw.stageWindow.originZ) / f.dx;
  if (!(gx >= 0 && gx <= f.width - 1 && gz >= 0 && gz <= f.height - 1)) return null;
  return bilinear(f.h, f.width, f.height, gx, gz);
}

/** The water's velocity at a point (m/s, world XZ). */
export interface FlowAt {
  u: number;
  w: number;
}

/**
 * The field's velocity at world (x, z), into `out`; false outside the window or with no field. A
 * dry cell (a bank, a rock) reads still: a hull alongside is in slack water. What a hull reads at
 * each point along its keel (#659 B): an eddy line is a difference between two of these.
 */
export function sampleSweFlowAt(x: number, z: number, out: FlowAt): boolean {
  const sw = stageState();
  const f = sw.stageWindow.fields;
  if (!f?.u || !f.w || !f.b || f.width <= 0 || f.height <= 0 || !(f.dx > 0) || f.u.length < f.width * f.height) return false;
  const gx = (x - sw.stageWindow.originX) / f.dx;
  const gz = (z - sw.stageWindow.originZ) / f.dx;
  if (!(gx >= 0 && gx <= f.width - 1 && gz >= 0 && gz <= f.height - 1)) return false;
  const depth = SWE_MEAN_DEPTH + bilinear(f.h, f.width, f.height, gx, gz) - bilinear(f.b, f.width, f.height, gx, gz);
  const wet = depth > SWE_DRY_DEPTH;
  out.u = wet ? bilinear(f.u, f.width, f.height, gx, gz) : 0;
  out.w = wet ? bilinear(f.w, f.width, f.height, gx, gz) : 0;
  return Number.isFinite(out.u) && Number.isFinite(out.w);
}
