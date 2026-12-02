/**
 * ChunkManager.ts — Treadmill segment orchestration for Watershed
 *
 * RESPONSIBILITIES:
 * - Maintain a fixed-size object pool of track segments
 * - Generate new segments ahead of the player (Catmull-Rom splines)
 * - Recycle old segments behind the player
 * - Detect biome transitions based on closest active segment (`detectBiome`,
 *   stepped by the SimCore `chunk-biome` system — see chunkBiomeSystem.ts)
 * - Track spawn points for segment-index-aware respawn
 *
 * ARCHITECTURE:
 * - Pure TypeScript class, no React dependencies
 * - TrackManager.tsx creates an instance and calls update() inside useFrame
 *   (pool: generate / enter / recycle); SimCore calls detectBiome() each sim step
 * - All NaN guards and tangent-continuity fixes from TrackManager are preserved
 */

import * as THREE from 'three';
import { GENERATION } from '../../constants/game';
import type { BiomeId } from '../../configs/biomes';
import {
  type MapManager,
  ChunkPool,
  ensureTangentContinuity,
  resolveGameplayProfile,
} from './MapSystem';
import { gameplayProfileForBiome, gameplayProfilesEqual, type GameplayProfile } from '../gameplay/gameplayProfile';
import type { NormalizedSegment } from '../reach/ReachNormalizer';
import {
  applyForecastToSegmentParams,
  resolveForecastState,
  type ForecastSegmentParams,
} from './flowForecast';
import { FLOW_FORECAST_STATES } from '../../constants/game';
import {
  type SegmentData,
  applyLiveForecast,
  createSegmentData,
} from './chunkForecastApply';

import { indexOfSpanAtZ, spanContainsZ, type ZSpan } from './segmentFrames';
import { gameEvents } from '../events/GameEvents';
import { defineRunState } from '../../sim/core/runScope';

export type { SegmentData } from './chunkForecastApply';

// =============================================================================
// TYPES
// =============================================================================

export interface RenderedSlot {
  slotIndex: number;
  active: boolean;
  segment: SegmentData | null;
}

export interface ChunkManagerCallbacks {
  onPoolChange?: () => void;
  onBiomeChange?: (biome: BiomeId, segmentIndex: number) => void;
  /**
   * The player (camera) has reached this segment — fired once per index, in
   * order, when the camera's z crosses into the segment's span.
   */
  onSegmentEnter?: (segmentIndex: number) => void;
  /**
   * A segment was appended to the treadmill, ~GENERATION_THRESHOLD ahead of
   * the camera. Only for work that must happen before the player arrives
   * (seamless map handoff); gameplay reacts to `onSegmentEnter`.
   */
  onSegmentGenerated?: (segmentIndex: number) => void;
}

export interface ChunkManagerOptions {
  mapManager: MapManager;
  reachSegments?: NormalizedSegment[] | null;
  forecastByIndex?: Map<number, string>;
  callbacks?: ChunkManagerCallbacks;
  /**
   * Segment index to begin pool initialisation from.
   * Defaults to 0 (summer meander start). Set to GLACIER_START_INDEX (-5)
   * to chain the glacier prelude before the meander.
   */
  startIndex?: number;
  /** Base procedural seed (`?seed=` override or default map seed). */
  proceduralBaseSeed?: number;
}

export interface ChunkManagerStats {
  active: number;
  total: number;
  nextId: number;
  spawnPointsTracked: number;
}

// =============================================================================
// CONSTANTS
// =============================================================================

const POOL_SIZE = GENERATION.POOL_SIZE;
const MAX_ACTIVE_SEGMENTS = GENERATION.MAX_ACTIVE_SEGMENTS;
const GENERATION_THRESHOLD = GENERATION.THRESHOLD;
/**
 * Sim seconds a new biome must stay under the camera before it commits.
 * Counted from `detectBiome(z, dt)` sim steps, never a wall-clock timer: the commit moment
 * feeds survival (cold biomes) and the water flow cap, so it must land on the
 * same frame on every run of a script or replay.
 */
export const BIOME_DEBOUNCE_SEC = 0.4;

/**
 * Centreline z span per segment curve. A segment's curve is built once and
 * never mutated (a reused pool slot gets a new curve), so the span is computed
 * on first lookup and the per-frame queries evaluate no curve at all.
 */
// run-state: cache — keyed by the path object; a pure function of it
const zSpans = new WeakMap<THREE.Curve<THREE.Vector3>, ZSpan>();
// run-state: scratch — written before every read, inside one call
const _spanPoint = new THREE.Vector3();

function zSpanOf(segment: SegmentData): ZSpan {
  let span = zSpans.get(segment.segmentPath);
  if (!span) {
    const zStart = segment.segmentPath.getPoint(0, _spanPoint).z;
    span = { zStart, zEnd: segment.segmentPath.getPoint(1, _spanPoint).z };
    zSpans.set(segment.segmentPath, span);
  }
  return span;
}

// =============================================================================
// THE LIVE MANAGER (read by the SimCore chunk-biome system)
// =============================================================================

const liveChunk = defineRunState('live-chunk-manager', () => ({
  liveManager: null as ChunkManager | null,
}));

/** The initialized manager of the mounted treadmill, or null (menu, tests, between runs). */
export function getLiveChunkManager(): ChunkManager | null {
  const cm = liveChunk();
  return cm.liveManager;
}

function setLiveChunkManager(manager: ChunkManager | null): void {
  const cm = liveChunk();
  cm.liveManager = manager;
}

// =============================================================================
// CHUNK MANAGER CLASS
// =============================================================================

export class ChunkManager {
  private pool: RenderedSlot[] = [];
  private activeOrder: number[] = [];
  private nextSegmentId = 0;
  private initialized = false;
  private mapManager: MapManager;
  private reachSegments: NormalizedSegment[] | null;
  private forecastByIndex: Map<number, string>;
  private callbacks: ChunkManagerCallbacks;
  private lastReportedBiome = 'canyonSummer';
  private spawnPoints = new Map<number, THREE.Vector3>();
  private lastEnteredSegment = -1;
  private pendingBiome: string | null = null;
  /** The pending segment's gameplay profile (debounced with the biome). */
  private pendingGameplay: Readonly<GameplayProfile> | null = null;
  private pendingBiomeSec = 0;
  /**
   * The gameplay profile of the segment the debounce last committed (#521 B):
   * moves with the biome commit, and on its own across a segment whose
   * authored `gameplay` override differs. Starts as the default biome's row,
   * matching `lastReportedBiome`.
   */
  private committedGameplay: Readonly<GameplayProfile> = gameplayProfileForBiome('canyonSummer');
  private startIndex: number;
  private proceduralBaseSeed?: number;
  private chunkPool = new ChunkPool();
  private readonly spanScratch: ZSpan[] = [];
  /** Active segments, refilled in place by the per-frame / per-step paths (#521 D). */
  private readonly updateScratch: SegmentData[] = [];
  private readonly queryScratch: SegmentData[] = [];
  /** `update()`'s result, rewritten each call (read at once by TrackManager). */
  private readonly updateResult: { poolChanged: boolean; segmentEntered?: number } = {
    poolChanged: false,
    segmentEntered: undefined,
  };

  constructor(options: ChunkManagerOptions) {
    this.mapManager = options.mapManager;
    this.reachSegments = options.reachSegments ?? null;
    this.forecastByIndex = options.forecastByIndex ?? new Map();
    this.callbacks = options.callbacks ?? {};
    this.startIndex = options.startIndex ?? 0;
    this.proceduralBaseSeed = options.proceduralBaseSeed;
  }

  // ---------------------------------------------------------------------------
  // Pool lifecycle
  // ---------------------------------------------------------------------------

  initializePool(): void {
    const pool: RenderedSlot[] = Array.from(
      { length: POOL_SIZE },
      (_, slotIndex) => ({ slotIndex, active: false, segment: null })
    );
    let previousSegment: SegmentData | null = null;
    const activeOrder: number[] = [];
    const segments = this.reachSegments;
    const spawnBatch: Record<number, { x: number; y: number; z: number }> = {};

    for (let i = 0; i < MAX_ACTIVE_SEGMENTS; i += 1) {
      // startIndex allows the pool to begin at a negative offset (glacier prelude)
      const index = this.startIndex + i;
      // reachSegments are always 0-based; only use them for non-negative indices
      const reachIdx = index - this.startIndex;
      const forecastState = resolveForecastState(this.forecastByIndex, index);
      const segment: SegmentData =
        segments && index >= 0 && segments[reachIdx]
          ? this.adaptReachSegment(segments[reachIdx], previousSegment, forecastState)
          : this.buildSegment(index, previousSegment);

      pool[i] = { slotIndex: i, active: true, segment };
      activeOrder.push(i);
      previousSegment = segment;
      this.nextSegmentId = index + 1;

      if (segment) {
        const sp = segment.segmentPath.getPoint(0);
        this.spawnPoints.set(segment.id, sp);
        spawnBatch[segment.id] = { x: sp.x, y: sp.y, z: sp.z };
      }
    }

    this.pool = pool;
    this.activeOrder = activeOrder;
    this.initialized = true;
    setLiveChunkManager(this);
    this.seedSpawnBiome(pool[0]?.segment ?? null);

    // One batched spawn update — avoids N Zustand/React flushes during cold boot.
    if (Object.keys(spawnBatch).length > 0) {
      gameEvents.emit('segment-spawns', { points: spawnBatch });
    }

    this.callbacks.onPoolChange?.();
  }

  reset(reachSegments?: NormalizedSegment[] | null): void {
    this.clearBiomeDebounce();
    this.reachSegments = reachSegments ?? null;
    this.initialized = false;
    this.nextSegmentId = this.startIndex;
    this.activeOrder = [];
    this.pool = Array.from({ length: POOL_SIZE }, (_, slotIndex) => ({
      slotIndex,
      active: false,
      segment: null,
    }));
    this.spawnPoints.clear();
    this.lastEnteredSegment = -1;
  }

  dispose(): void {
    const cm = liveChunk();
    this.clearBiomeDebounce();
    if (cm.liveManager === this) setLiveChunkManager(null);
    this.initialized = false;
    this.activeOrder = [];
    this.pool = [];
    this.spawnPoints.clear();
    this.lastEnteredSegment = -1;
  }

  // ---------------------------------------------------------------------------
  // Synthetic segment entry (for screenshot/teleport harnesses)
  // ---------------------------------------------------------------------------

  /**
   * Replay the segment-enter side effects for a target index.
   * Callers should invoke this once for every skipped index so that flow,
   * biome, audio and journey-complete state accumulate incrementally rather
   * than jumping cold. Updates lastEnteredSegment so real treadmill
   * progression does not double-fire.
   */
  synthesizeSegmentEnter(index: number): void {
    if (!this.initialized || index <= this.lastEnteredSegment) return;
    this.lastEnteredSegment = index;
    this.callbacks.onSegmentEnter?.(index);
  }

  getLastEnteredSegment(): number {
    return this.lastEnteredSegment;
  }

  /**
   * Generate the next segment into the oldest slot (or a free one). The
   * treadmill calls this when the camera nears the newest end; the spawn
   * profiler (#487) calls it through `appendForHarness`, because headless the
   * player cannot move.
   */
  private appendSegment(activeSegments: SegmentData[]): boolean {
    const { pool, activeOrder } = this;
    const newestEndPoint = activeSegments[activeSegments.length - 1].segmentPath.getPoint(1);
    const currentActive = [...activeOrder];
    const slotToRecycle =
      currentActive.length >= MAX_ACTIVE_SEGMENTS
        ? currentActive.shift()
        : currentActive.length;

    if (slotToRecycle === undefined) {
      return false;
    }

    const recycledSlot = pool[slotToRecycle];
    if (recycledSlot?.segment?._baseChunk) {
      this.chunkPool.release(recycledSlot.segment._baseChunk);
    }

    const previousSegment = activeSegments[activeSegments.length - 1];

    // Defensive epsilon guard: check for gaps between segments
    if (previousSegment) {
      const prevEnd = previousSegment.segmentPath.getPoint(1);
      const gap = prevEnd.distanceTo(newestEndPoint);
      if (gap > 0.001) {
        console.warn(
          `[ChunkManager] Handoff gap detected: ${gap.toFixed(4)} — proceeding with caution`
        );
      }
    }

    const nextIndex = this.nextSegmentId;
    const nextSegment = this.buildSegment(nextIndex, previousSegment, true);
    nextSegment.buildAhead = true;

    // Atomic pool swap
    pool[slotToRecycle] = {
      slotIndex: slotToRecycle,
      active: true,
      segment: nextSegment,
    };

    activeOrder.splice(0, 1);
    activeOrder.push(slotToRecycle);

    this.nextSegmentId += 1;

    // Track spawn point
    const spawnPoint = nextSegment.segmentPath.getPoint(0);
    this.spawnPoints.set(nextSegment.id, spawnPoint);

    // Broadcast spawn point for respawn system
    gameEvents.emit('segment-spawn', {
      segmentIndex: nextSegment.id,
      spawnPoint: { x: spawnPoint.x, y: spawnPoint.y, z: spawnPoint.z },
    });

    this.callbacks.onSegmentGenerated?.(nextIndex);
    return true;
  }

  /** Append one segment regardless of the camera (screenshot/profile harnesses only). */
  appendForHarness(): boolean {
    if (!this.initialized) return false;
    const activeSegments = this.getActiveSegments();
    if (activeSegments.length === 0) return false;
    return this.appendSegment(activeSegments);
  }

  // ---------------------------------------------------------------------------
  // Per-frame update
  // ---------------------------------------------------------------------------

  /**
   * Pool upkeep for the camera at `cameraZ`: generate ahead, report segment
   * entry. Biome detection is not here any more — it is a sim system
   * (`detectBiome`, stepped by SimCore), so upkeep takes no delta.
   */
  update(cameraZ: number): { poolChanged: boolean; segmentEntered?: number } {
    const result = this.updateResult;
    result.poolChanged = false;
    result.segmentEntered = undefined;
    if (!this.initialized) return result;

    let poolChanged = false;
    let segmentEntered: number | undefined;

    // Active segments for the threshold checks (a reused list, no per-frame array).
    const activeSegments = this.collectActive(this.updateScratch);
    if (activeSegments.length === 0) return result;

    // ---- Generation threshold: create new segment ahead ----
    // The newest segment's end z (its cached span: no curve evaluation per frame).
    if (cameraZ - zSpanOf(activeSegments[activeSegments.length - 1]).zEnd < GENERATION_THRESHOLD) {
      poolChanged = this.appendSegment(activeSegments);
    }

    // ---- Segment entry: the segment the camera is actually on ----
    // Entry used to fire on *generation*, ~150 m (3–4 segments) ahead of the
    // player, so checkpoints, portage exits, gravity and flow all switched
    // early. Now it follows the camera; skipped indices (a waterfall's span is
    // only a few metres of z) are replayed in order.
    const occupied = this.findSegmentAtZ(cameraZ);
    if (occupied && occupied.id > this.lastEnteredSegment) {
      const first = Math.max(this.lastEnteredSegment + 1, this.collectActive(this.queryScratch)[0]?.id ?? occupied.id);
      for (let id = first; id <= occupied.id; id += 1) {
        this.lastEnteredSegment = id;
        segmentEntered = id;
        this.callbacks.onSegmentEnter?.(id);
      }
    }

    // Recycling needs no check here: the oldest slot is reused by the next
    // append (generation block above) once it is behind the player.

    if (poolChanged) {
      this.callbacks.onPoolChange?.();
    }

    result.poolChanged = poolChanged;
    result.segmentEntered = segmentEntered;
    return result;
  }

  /**
   * Biome change detection for the camera at `cameraZ`, advanced by `dtSec` of
   * sim time (the SimCore `chunk-biome` system calls this once per fixed step).
   * Returns the biome that is pending or just committed, if it differs from the
   * last reported one.
   */
  detectBiome(cameraZ: number, dtSec: number): string | undefined {
    if (!this.initialized) return undefined;

    const activeSegments = this.collectActive(this.queryScratch);
    if (activeSegments.length === 0) return undefined;

    const closestSegment = this.segmentAtZ(activeSegments, cameraZ);

    if (
      closestSegment &&
      (closestSegment.biome !== this.lastReportedBiome ||
        !gameplayProfilesEqual(closestSegment.gameplay, this.committedGameplay))
    ) {
      const newBiome = closestSegment.biome;

      // Debounce rapid toggles: the segment's biome (and its gameplay profile)
      // commits once it has held for BIOME_DEBOUNCE_SEC of sim time (a toggle
      // back restarts the count).
      if (
        this.pendingBiome !== newBiome ||
        this.pendingGameplay === null ||
        !gameplayProfilesEqual(this.pendingGameplay, closestSegment.gameplay)
      ) {
        this.pendingBiome = newBiome;
        this.pendingGameplay = closestSegment.gameplay;
        this.pendingBiomeSec = 0;
      }
      this.pendingBiomeSec += Math.max(0, dtSec);
      // ε: 24 × (1/60) sums to a hair under 0.4 in float64.
      if (this.pendingBiomeSec >= BIOME_DEBOUNCE_SEC - 1e-9) {
        this.clearBiomeDebounce();
        this.commitSegment(closestSegment);
      }

      return newBiome;
    }

    this.clearBiomeDebounce();
    return undefined;
  }

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  /** Active segment whose centreline z span contains `z` (downstream is −z). */
  findSegmentAtZ(z: number): SegmentData | null {
    const segment = this.segmentAtZ(this.collectActive(this.queryScratch), z);
    return segment && spanContainsZ(zSpanOf(segment), z) ? segment : null;
  }

  /** Id of the active segment at `z` — containing it, else nearest by z; -1 with none active. */
  segmentIndexAtZ(z: number): number {
    return this.segmentAtZ(this.collectActive(this.queryScratch), z)?.id ?? -1;
  }

  /** `indexOfSpanAtZ` over `segments`' cached spans; no curve evaluation, no allocation. */
  private segmentAtZ(segments: readonly SegmentData[], z: number): SegmentData | null {
    const spans = this.spanScratch;
    spans.length = segments.length;
    for (let i = 0; i < segments.length; i += 1) spans[i] = zSpanOf(segments[i]);
    const index = indexOfSpanAtZ(spans, z);
    return index < 0 ? null : segments[index];
  }

  /** The active segments, oldest first, into `out` (cleared first). */
  private collectActive(out: SegmentData[]): SegmentData[] {
    out.length = 0;
    const { activeOrder, pool } = this;
    for (let i = 0; i < activeOrder.length; i += 1) {
      const segment = pool[activeOrder[i]]?.segment;
      if (segment !== null && segment !== undefined) out.push(segment);
    }
    return out;
  }

  getActiveSegments(): SegmentData[] {
    return this.activeOrder
      .map((slotIndex) => this.pool[slotIndex]?.segment)
      .filter((s): s is SegmentData => s !== null);
  }

  getRenderedSlots(): RenderedSlot[] {
    const activeSet = new Set(this.activeOrder);
    return this.pool.map((slot) => ({
      slotIndex: slot.slotIndex,
      active: activeSet.has(slot.slotIndex) && slot.segment !== null,
      segment: slot.segment,
    }));
  }

  getSegmentSpawnPoint(index: number): THREE.Vector3 | null {
    return this.spawnPoints.get(index) ?? null;
  }

  getStats(): ChunkManagerStats {
    return {
      active: this.activeOrder.length,
      total: this.pool.length,
      nextId: this.nextSegmentId,
      spawnPointsTracked: this.spawnPoints.size,
    };
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  getCurrentBiome(): string {
    return this.lastReportedBiome;
  }

  /** The gameplay profile the biome debounce last committed (see `committedGameplay`). */
  getCommittedGameplay(): Readonly<GameplayProfile> {
    return this.committedGameplay;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private buildSegment(
    index: number,
    previousSegment: SegmentData | null,
    ensureContinuity = false
  ): SegmentData {
    const segments = this.reachSegments;
    const forecastState = resolveForecastState(this.forecastByIndex, index);

    if (segments && segments[index]) {
      return this.adaptReachSegment(segments[index], previousSegment, forecastState);
    }

    return createSegmentData(
      index,
      previousSegment,
      forecastState,
      this.mapManager,
      ensureContinuity,
      this.proceduralBaseSeed,
    );
  }

  private adaptReachSegment(
    seg: NormalizedSegment,
    previousSegment: SegmentData | null,
    forecastState: string = FLOW_FORECAST_STATES.NORMAL,
  ): SegmentData {
    const forecastBase: ForecastSegmentParams = seg._forecastBase ?? {
      type: seg.type === 'pond' ? 'normal' : seg.type,
      width: seg.width,
      waterWidth: seg.waterWidth,
      flowSpeed: seg.flowSpeed,
      particleCount: seg.particleCount,
      rockDensity: seg.rockDensity,
      cameraShake: seg.cameraShake,
      hasBridge: Boolean(seg.config?.hasBridge),
      washedOutGap: Boolean(seg.config?.washedOutGap),
    };

    const points =
      previousSegment?.points
        ? ensureTangentContinuity(
            previousSegment.points,
            seg.points.map((p) => p.clone()),
          )
        : seg.points.map((p) => p.clone());

    const applied = applyForecastToSegmentParams(forecastBase, forecastState);
    const tension = applied.type === 'pond' ? 0.1 : 0.5;
    const segmentPath = new THREE.CatmullRomCurve3(points, false, 'catmullrom', tension);

    return {
      ...seg,
      points,
      segmentPath,
      gameplay: resolveGameplayProfile(seg),
      type: applied.type,
      width: applied.width,
      waterWidth: applied.waterWidth,
      flowSpeed: applied.flowSpeed,
      particleCount: applied.particleCount,
      rockDensity: applied.rockDensity,
      cameraShake: applied.cameraShake ?? 0,
      segmentState: applied.segmentState,
      washedOutGap: applied.washedOutGap,
      slipperinessAdd: applied.slipperinessAdd,
      surviveBonus: applied.surviveBonus,
      _forecastBase: forecastBase,
      config: {
        ...seg.config,
        washedOutGap: applied.washedOutGap,
      },
    };
  }

  /** Live forecast updates — re-apply multipliers to the active pool without resetting geometry. */
  setForecastByIndex(forecastByIndex: Map<number, string>): void {
    this.forecastByIndex = forecastByIndex;
    if (!this.initialized) return;

    let changed = false;
    for (const slotIndex of this.activeOrder) {
      const slot = this.pool[slotIndex];
      if (!slot?.segment) continue;

      const nextState = resolveForecastState(this.forecastByIndex, slot.segment.id);
      if (slot.segment.segmentState === nextState) continue;

      slot.segment = applyLiveForecast(slot.segment, nextState);
      changed = true;
    }

    if (changed) {
      this.callbacks.onPoolChange?.();
    }
  }

  setReachSegments(reachSegments: NormalizedSegment[] | null): void {
    this.reachSegments = reachSegments ?? null;
  }

  /**
   * Hot-swap the config source without wiping the live pool / vehicle continuity.
   * Used by seamless map handoff so the treadmill keeps generating from the
   * current nextSegmentId.
   */
  setMapManager(mapManager: MapManager): void {
    this.mapManager = mapManager;
  }

  getMapManager(): MapManager {
    return this.mapManager;
  }

  getNextSegmentId(): number {
    return this.nextSegmentId;
  }

  private clearBiomeDebounce(): void {
    this.pendingBiome = null;
    this.pendingGameplay = null;
    this.pendingBiomeSec = 0;
  }

  /** The debounce settled on `segment`: its gameplay profile, and its biome if that changed. */
  private commitSegment(segment: SegmentData): void {
    this.committedGameplay = segment.gameplay;
    if (segment.biome !== this.lastReportedBiome) this.reportBiome(segment.biome, segment.id);
  }

  private reportBiome(biome: BiomeId, segmentIndex: number): void {
    this.lastReportedBiome = biome;
    this.callbacks.onBiomeChange?.(biome, segmentIndex);
    gameEvents.emit('biome-change', { biome, segmentIndex });
  }

  /**
   * The run starts in the spawn segment's biome: report it once at pool init
   * (a map that opens in a glacier prelude is cold from frame 1), rather than
   * leaving `lastReportedBiome` at a default the debounce then has to correct.
   */
  private seedSpawnBiome(spawnSegment: SegmentData | null): void {
    if (!spawnSegment) return;
    this.commitSegment(spawnSegment);
  }
}
