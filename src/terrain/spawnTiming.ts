import { queryFlags } from '../config/queryFlags';
import { traceName, traceRecording, traceSpanAt } from '../debug/trace/traceProbe';
/**
 * spawnTiming — user-timing measures around a treadmill segment's mount (#487 Phase B).
 *
 * Off unless the page was opened with `?spawnProfile=1`;
 * `verification/spawn_profile.mjs` reads the measures and attributes `longtask`
 * entries to the mounts they overlap. Two measures per segment, keyed by the
 * segment's path object (a recycled slot gets a new path):
 *
 *   segment-build  TrackSegment's own render: channel profile, placement, and
 *                  the canyon / collision / wall / water geometry
 *                  (`detail.geometryMs` is the geometry's share).
 *   segment-mount  The same start through TrackSegment's passive effect, which
 *                  React runs after every descendant's effects — so the whole
 *                  subtree's render, commit, and effects (Rapier collider
 *                  creation, decoration instancing) are inside it.
 *
 * While a trace records (#559 D) the same two spans land on the timeline's
 * `segments` track (their own row: a mount straddles frames), measured or not.
 *
 * #620 B.1 splits `segment-mount` into its phases, on the same row and only
 * while tracing (they sit inside the mount span, so the row still nests):
 *
 *   mount-render       mount start → the subtree's first layout effect
 *                      (`<SegmentCommitProbe>`, TrackSegment's first leaf):
 *                      every descendant's render plus React's mutation phase
 *                      (three objects attached to the scene).
 *   mount-commit       → TrackSegment's own layout effect, which React runs
 *                      after every descendant's: layout effects (instance-pool
 *                      registration — its own `pool-register` spans — refs).
 *   mount-gap          → the subtree's first passive effect: whatever ran
 *                      between the commit and React flushing passive effects,
 *                      typically a whole R3F frame.
 *   mount-effects      → TrackSegment's passive effect (the mount's end):
 *                      passive effects — Rapier colliders, light borrows.
 *   mount-first-frame  the first R3F frame that began after the commit: the
 *                      frame that draws the segment, so the GPU uploads and any
 *                      program it is the first to use land here.
 */

export interface SpawnTimingDetail {
  segmentId: number;
  biome: string;
  /** Where the geometry came from: 'main' (TS on this thread) or 'worker' (a sim-worker tile). */
  source: 'main' | 'worker';
  /** The part of segment-build spent in useGeometries (0 when the tile came from the worker). */
  geometryMs: number;
}

const enabled =
  typeof performance !== 'undefined' &&
  typeof performance.measure === 'function' &&
  queryFlags().spawnProfile;

/**
 * True on a `?spawnProfile=1` page. LODManager then holds the preset it booted
 * with: the profile measures Medium and High, and on a software rasterizer the
 * adaptive ladder would otherwise walk both down to Low within seconds.
 */
export function spawnProfileEnabled(): boolean {
  return enabled;
}

interface Pending {
  start: number;
  detail: SpawnTimingDetail;
  mounted: boolean;
  /** #620 B.1 phase marks; 0 until reached. */
  commitAt: number;
  layoutAt: number;
  passiveAt: number;
}

const pending = new WeakMap<object, Pending>();

const BUILD_SPAN = traceName('segment-build', 'segments');
const MOUNT_SPAN = traceName('segment-mount', 'segments');
const RENDER_PHASE = traceName('mount-render', 'segments');
const COMMIT_PHASE = traceName('mount-commit', 'segments');
const GAP_PHASE = traceName('mount-gap', 'segments');
const EFFECTS_PHASE = traceName('mount-effects', 'segments');
const FIRST_FRAME = traceName('mount-first-frame', 'segments');

/** Commits waiting for their first frame (`noteMountFrame`). */
let framesArmed = false;
let armedAt = 0;

const timing = () => enabled || traceRecording();

/** `performance.now()` when profiling or tracing, else 0 (no clock read on the hot path). */
export function spawnTimingStart(): number {
  return timing() ? performance.now() : 0;
}

/** After the render that built `key`'s geometry. Once per key. */
export function noteSegmentBuilt(key: object | null | undefined, start: number, detail: SpawnTimingDetail): void {
  if (!timing() || !key || start <= 0 || pending.has(key)) return;
  pending.set(key, { start, detail, mounted: false, commitAt: 0, layoutAt: 0, passiveAt: 0 });
  const end = performance.now();
  if (enabled) performance.measure('segment-build', { start, end, detail });
  traceSpanAt(BUILD_SPAN, start, end);
}

/** From TrackSegment's passive effect, once the subtree for `key` committed. */
export function noteSegmentMounted(key: object | null | undefined): void {
  if (!timing() || !key) return;
  const entry = pending.get(key);
  if (!entry || entry.mounted) return;
  entry.mounted = true;
  const end = performance.now();
  if (enabled) performance.measure('segment-mount', { start: entry.start, end, detail: entry.detail });
  traceSpanAt(MOUNT_SPAN, entry.start, end);
  if (entry.layoutAt > 0 && entry.passiveAt >= entry.layoutAt) {
    traceSpanAt(GAP_PHASE, entry.layoutAt, entry.passiveAt);
    traceSpanAt(EFFECTS_PHASE, entry.passiveAt, end);
  }
}

/** The subtree's first layout effect (`<SegmentCommitProbe>`): render + mutation are done. */
export function noteSegmentCommitStart(key: object | null | undefined): void {
  if (!traceRecording() || !key) return;
  const entry = pending.get(key);
  if (entry && !entry.mounted && entry.commitAt === 0) entry.commitAt = performance.now();
}

/** TrackSegment's own layout effect: every layout effect below it has run. */
export function noteSegmentCommitted(key: object | null | undefined): void {
  if (!traceRecording() || !key) return;
  const entry = pending.get(key);
  if (!entry || entry.mounted || entry.commitAt === 0 || entry.layoutAt !== 0) return;
  entry.layoutAt = performance.now();
  traceSpanAt(RENDER_PHASE, entry.start, entry.commitAt);
  traceSpanAt(COMMIT_PHASE, entry.commitAt, entry.layoutAt);
  framesArmed = true;
  armedAt = entry.layoutAt;
}

/** The subtree's first passive effect (`<SegmentCommitProbe>`). */
export function noteSegmentEffectsStart(key: object | null | undefined): void {
  if (!traceRecording() || !key) return;
  const entry = pending.get(key);
  if (entry && !entry.mounted && entry.layoutAt > 0 && entry.passiveAt === 0) entry.passiveAt = performance.now();
}

/**
 * Every finished R3F frame while tracing (FrameWorkTimer). The first frame
 * that began after a commit is that commit's `mount-first-frame`; commits that
 * share a frame share its span.
 */
export function noteMountFrame(frameStart: number, frameEnd: number): void {
  if (!framesArmed || frameStart < armedAt) return;
  framesArmed = false;
  traceSpanAt(FIRST_FRAME, frameStart, frameEnd);
}
