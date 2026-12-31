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
import { type MapManager, ChunkPool } from './MapSystem';
import { gameplayProfileForBiome, gameplayProfilesEqual, type GameplayProfile } from '../gameplay/gameplayProfile';
import type { NormalizedSegment } from '../reach/ReachNormalizer';
import { resolveForecastState } from './flowForecast';
import { type SegmentData, applyLiveForecast } from './chunkForecastApply';
import { adaptReachSegment, buildSegment, type ChunkConfigSource } from './chunkConfig';
import { segmentAtZ, zSpanOf } from './chunkSpans';
import type { SetPiece } from './setPiece';
import { getLiveChunkManager, setLiveChunkManager } from './liveChunkManager';
import { TreadmillSetPieces } from './treadmillSetPieces';
import type {
  ChunkManagerCallbacks,
  ChunkManagerOptions,
  ChunkManagerStats,
  RenderedSlot,
} from './chunkTypes';
import { spanContainsZ, type ZSpan } from './segmentFrames';
import { gameEvents } from '../events/GameEvents';

export type { SegmentData } from './chunkForecastApply';
export { getLiveChunkManager };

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
  private proceduralBaseSeed?: number | undefined;
  private chunkPool = new ChunkPool();
  private readonly spanScratch: ZSpan[] = [];
  private readonly setPieces = new TreadmillSetPieces(() => ({
    mapManager: this.mapManager,
    reachSegments: this.reachSegments,
    forecastByIndex: this.forecastByIndex,
  }));
  /** Active segments, refilled in place by the per-frame / per-step paths (#521 D). */
  private readonly updateScratch: SegmentData[] = [];
  private readonly queryScratch: SegmentData[] = [];
  /** `update()`'s result, rewritten each call (read at once by TrackManager). */
  private readonly updateResult: { poolChanged: boolean; segmentEntered?: number | undefined } = {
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
          ? adaptReachSegment(segments[reachIdx], previousSegment, forecastState)
          : buildSegment(this.configSource(), index, previousSegment);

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
    this.setPieces.clear();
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
    this.setPieces.clear();
    this.lastEnteredSegment = -1;
  }

  dispose(): void {
    this.clearBiomeDebounce();
    if (getLiveChunkManager() === this) setLiveChunkManager(null);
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
    const nextSegment = buildSegment(this.configSource(), nextIndex, previousSegment, true);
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
    // A segment that finishes a map attaches the next one in that call (#668 C).
    this.setPieces.clear();
    return true;
  }

  /** Append one segment regardless of the camera (harnesses only). Notifies as `update` does, so frames republish. */
  appendForHarness(): boolean {
    const activeSegments = this.initialized ? this.getActiveSegments() : [];
    if (activeSegments.length === 0 || !this.appendSegment(activeSegments)) return false;
    this.callbacks.onPoolChange?.();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Per-frame update
  // ---------------------------------------------------------------------------

  /**
   * Pool upkeep for the camera at `cameraZ`: generate ahead, report segment
   * entry. Biome detection is not here any more — it is a sim system
   * (`detectBiome`, stepped by SimCore), so upkeep takes no delta.
   */
  update(cameraZ: number): { poolChanged: boolean; segmentEntered?: number | undefined } {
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
      // Not past the end of an open-ended river (a fork not yet taken).
      if (this.mapManager.hasChunk?.(this.nextSegmentId) !== false) poolChanged = this.appendSegment(activeSegments);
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

    // Recycling needs no check here: the next append reuses the oldest slot, behind the player.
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

    const closestSegment = segmentAtZ(this.spanScratch, activeSegments, cameraZ);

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
    const segment = segmentAtZ(this.spanScratch, this.collectActive(this.queryScratch), z);
    return segment && spanContainsZ(zSpanOf(segment), z) ? segment : null;
  }

  /** Id of the active segment at `z` — containing it, else nearest by z; -1 with none active. */
  segmentIndexAtZ(z: number): number {
    return segmentAtZ(this.spanScratch, this.collectActive(this.queryScratch), z)?.id ?? -1;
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

  /** The set-piece segment `index` is in (systems/map/setPiece.ts). */
  setPieceAt(index: number): SetPiece {
    return this.setPieces.at(index);
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  /** What config resolution reads (see chunkConfig.ts). */
  private configSource(): ChunkConfigSource {
    return {
      reachSegments: this.reachSegments,
      forecastByIndex: this.forecastByIndex,
      mapManager: this.mapManager,
      proceduralBaseSeed: this.proceduralBaseSeed,
    };
  }

  /** Live forecast updates — re-apply multipliers to the active pool without resetting geometry. */
  setForecastByIndex(forecastByIndex: Map<number, string>): void {
    this.forecastByIndex = forecastByIndex;
    this.setPieces.clear();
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
    this.setPieces.clear();
  }

  /**
   * Hot-swap the config source without wiping the live pool / vehicle continuity.
   * Used by seamless map handoff so the treadmill keeps generating from the
   * current nextSegmentId.
   */
  setMapManager(mapManager: MapManager): void {
    this.mapManager = mapManager;
    this.setPieces.clear();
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
