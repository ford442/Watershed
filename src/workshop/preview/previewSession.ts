/**
 * previewSession.ts — the reach under the editor's cursor, with water in it (#658 B).
 *
 * A second run on the page, with no vehicle: SimCore stepping the weather and the hazards, the
 * shallow-water field and the river router in a sim worker of its own, over the segments the
 * window covers. Everything it holds lives in its own `Run`, entered only inside a synchronous
 * `withRun`, and in its own worker, so the played run underneath is not touched: its store, its
 * grid, its router and its hazards stay exactly as they were (previewSession.test.ts).
 *
 *   edit    `setLevel` compares each covered segment's build key (segmentFrame.ts) with the one
 *           on screen and asks the worker (BUILD_TILE) for the ones that changed. When the last
 *           lands, the beds are swapped together and the SWE window warm-restarts: it is placed
 *           afresh, filled with the routed river (sweHost.ts, `window === null`). The router keeps
 *           running, so a flood under way stays under way.
 *   focus   the window sits on the selected segment's middle.
 *   time    `frame(delta, speed)`. Paused, an edit still runs a short settle, so the water shown
 *           is the edited river's.
 *
 * Not the headless harness: `sim/headless/` is Verify's alone (check-dependency-direction.mjs).
 */
import * as THREE from 'three';
import { createRunContext, disposeRunContext, type RunContext } from '../../sim/core/RunContext';
import { SIM_DT } from '../../sim/core/SimCore';
import { withRun } from '../../sim/core/runScope';
import { openSimWorkerProxy, type SimWorkerProxy } from '../../sim/createSimWorkerProxy';
import { createWorkerSweSim, type WorkerSweSim } from '../../sim/workerSweSim';
import { runGameStore } from '../../systems/GameState';
import type { HazardStepper } from '../../systems/hazards/hazardRuntime';
import { HAZARD_SIM_ORDER } from '../../systems/hazards/hazardSimSystem';
import { getLiveHazards } from '../../systems/hazards/hazardLive';
import { getActiveLaunchHour, initRunSession } from '../../systems/journey/runSession';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { buildSegmentFrame, publishSegmentFrames } from '../../systems/map/segmentFrames';
import { setActiveUserRiver } from '../../systems/map/userRiverSession';
import {
  createSegmentBathymetrySource,
  registerSegmentBathymetry,
  sampleWaterSheetY,
  unregisterSegmentBathymetry,
} from '../../systems/water/bathymetrySampler';
import { parseHydroEvents } from '../../systems/water/hydroEvents';
import { getSWEHeightFieldSnapshot, setSWEActiveBudget, type SWEHeightFieldSnapshot } from '../../systems/water/SWEHeightField';
import {
  createSweHostState,
  disposeSweHostRouters,
  resetSweHostForGrid,
  presentSweHost,
  stepSweHost,
  type SweHostState,
} from '../../systems/water/sweHost';
import { SWE_MEAN_DEPTH, type SWEBudget } from '../../systems/water/sweQuality';
import { SWE_DRY_BANK_BED } from '../../systems/water/sweBedGuard';
import { SWE_FLOW_CHANNELS } from '../../systems/water/sweSurfaceField';
import { sampleSweFlowAt, sampleSweStage } from '../../systems/water/sweStageProbe';
import { createWeatherSimSystem } from '../../systems/weather/weatherSimSystem';
import { segmentMeshSpec, type SegmentMeshBuffers } from '../../terrain/segmentMeshBuild';
import { segmentFrame, type SegmentFrame } from '../placement/segmentFrame';
import { FloodLine } from './floodLine';

/** The campaign map a player river borrows its chain, forecast and atmosphere from (Test run's too). */
const BACKING_MAP = 'meander';

/**
 * The preview's field: 64 × 96 m at 1 m, 30 steps a second. A canyon wall to wall and a segment
 * end to end, in fewer cells than Ultra's window. (The game's Low preset has no field at all.)
 */
export const PREVIEW_SWE_BUDGET: SWEBudget = {
  enabled: true,
  width: 64,
  height: 96,
  cellSize: 1,
  stepHz: 30,
  displacementScale: 1,
};

/** The rasterizer clamps walls, and everything off the river, to the dry-bank bed. */
export const PREVIEW_BANK_BED = SWE_DRY_BANK_BED - 0.01;

/** Steps one frame may take (4× at 20 fps): the rest of the backlog is dropped. */
const MAX_STEPS_PER_FRAME = 12;
/** Steps a paused preview still runs after an edit, a few per frame. */
const SETTLE_STEPS = 30;
const SETTLE_STEPS_PER_FRAME = 4;
/** Metres past the window's ends a segment still counts as under it. */
const COVER_MARGIN = 4;

interface Tile {
  key: string;
  frame: SegmentFrame;
  meshes: SegmentMeshBuffers | null;
}

function halfFloatTexture(channels: number, format: THREE.PixelFormat): THREE.DataTexture {
  const { width, height } = PREVIEW_SWE_BUDGET;
  const texture = new THREE.DataTexture(new Uint16Array(width * height * channels), width, height, format, THREE.HalfFloatType);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

export class PreviewSession {
  readonly floodLine = new FloodLine(PREVIEW_SWE_BUDGET.height);
  /** Path column per grid row, NaN where no segment is under it. */
  readonly centre = new Float32Array(PREVIEW_SWE_BUDGET.height).fill(NaN);
  /** Still-sheet world y per cell, NaN off the river's segments. */
  readonly sheetY = new Float32Array(PREVIEW_SWE_BUDGET.width * PREVIEW_SWE_BUDGET.height).fill(NaN);
  /** Goes up when the window moves or the beds under it change: `centre` and `sheetY` were rewritten. */
  windowRevision = 0;
  /** Goes up when the segments on screen change. */
  tilesRevision = 0;
  /** Goes up with each worker frame of the field as it now stands. */
  fieldRevision = 0;
  /** Goes up with the first field after a warm restart: the edit is on screen. */
  riverRevision = 0;

  private readonly ctx: RunContext;
  private readonly grid: WorkerSweSim;
  private readonly host: SweHostState;
  private readonly hazards: HazardStepper;
  private readonly tiles = new Map<number, Tile>();
  /** Tiles asked of the worker, by segment: the key each should land with. */
  private pending = new Map<number, string>();
  private wanted: SegmentFrame[] = [];
  private level: LevelData | null = null;
  private focus = 0;
  private readonly anchor = { x: 0, z: 0 };
  private originX = NaN;
  private originZ = NaN;
  private accumulator = 0;
  private settle = 0;
  private awaitingField = false;
  /** `grid.fieldVersion` when the host last ran: a later value is a frame the worker sent since. */
  private knownVersion = 0;
  private disposed = false;

  /** `createHazards` runs inside the preview's run: the stepper wires its log to the run it is made in. */
  constructor(
    private readonly proxy: SimWorkerProxy,
    createHazards: () => HazardStepper,
  ) {
    const { width, height, cellSize } = PREVIEW_SWE_BUDGET;
    this.ctx = createRunContext('workshop-preview');
    this.grid = createWorkerSweSim(proxy, width, height, cellSize);
    this.host = createSweHostState({ page: false });
    this.host.grid = this.grid;
    this.host.texture = halfFloatTexture(1, THREE.RedFormat);
    this.host.flowTexture = halfFloatTexture(SWE_FLOW_CHANNELS, THREE.RGBAFormat);
    this.hazards = this.inRun(createHazards);
    this.inRun(() => {
      const { sim } = this.ctx;
      initRunSession({ mapId: BACKING_MAP });
      setSWEActiveBudget(PREVIEW_SWE_BUDGET);
      const store = runGameStore(this.ctx.run).hook;
      store.setState({ isPaused: false });
      sim.register(createWeatherSimSystem());
      sim.register({
        id: 'hazards',
        order: HAZARD_SIM_ORDER,
        step: (ctx, dt) => this.hazards.step(ctx, dt),
        reset: () => this.hazards.reset(),
      });
      sim.ctx.game = { state: () => store.getState() };
      sim.ctx.water.stageAt = sampleSweStage;
      sim.ctx.water.flowAt = sampleSweFlowAt;
      sim.ctx.water.launchHour = getActiveLaunchHour();
    });
  }

  private inRun<R>(fn: () => R): R {
    return withRun(this.ctx.run, fn);
  }

  get failed(): string | null {
    return this.proxy.failed;
  }

  /** Preview clock, sim seconds. */
  get clock(): number {
    return this.ctx.sim.ctx.time;
  }

  get stage(): { h: Float32Array; b: Float32Array } {
    return this.grid;
  }

  get origin(): { x: number; z: number } {
    return { x: this.originX, z: this.originZ };
  }

  /** Where the preview is looking: the selected segment's middle. */
  get focusPoint(): { x: number; z: number } {
    return this.anchor;
  }

  /** The segments on screen. */
  meshes(): Array<{ index: number; key: string; meshes: SegmentMeshBuffers }> {
    const out: Array<{ index: number; key: string; meshes: SegmentMeshBuffers }> = [];
    for (const [index, t] of this.tiles) if (t.meshes) out.push({ index, key: t.key, meshes: t.meshes });
    return out;
  }

  /** The field as the render side reads it (its textures, its window, its version). */
  snapshot(): SWEHeightFieldSnapshot {
    return this.inRun(getSWEHeightFieldSnapshot);
  }

  /** The hazard under way (telegraphing or active), or null. */
  liveHazard() {
    return this.inRun(() => getLiveHazards().find((h) => h.phase !== 'armed') ?? null);
  }

  /** Water widths over the selected segment, in metres. */
  widths(): { now: number; peak: number } {
    const frame = this.tiles.get(this.focus)?.frame;
    if (!frame || !Number.isFinite(this.originZ)) return { now: 0, peak: 0 };
    const { cellSize } = PREVIEW_SWE_BUDGET;
    const zs = [frame.path.getPoint(0).z, frame.path.getPoint(1).z];
    const from = Math.ceil((Math.min(...zs) - this.originZ) / cellSize);
    const to = Math.floor((Math.max(...zs) - this.originZ) / cellSize);
    const w = this.floodLine.widths(from, to);
    return { now: w.now * cellSize, peak: w.peak * cellSize };
  }

  /** The river as edited. The caller debounces. */
  setLevel(level: LevelData): void {
    if (this.disposed || level === this.level) return;
    this.level = level;
    this.inRun(() => {
      // No content hash: nothing in the preview keys on one, and hashing the level is per edit.
      setActiveUserRiver({ id: 'workshop-preview', label: 'preview', level, hash: 'preview' });
      this.ctx.sim.ctx.water.hydroEvents = parseHydroEvents(level.hydroEvents);
    });
    this.syncTiles();
  }

  /** Put the window on segment `index`. */
  setFocus(index: number): void {
    if (this.disposed || index === this.focus) return;
    this.focus = index;
    this.syncTiles();
  }

  /** Set hazard `id` off, with the window on its segment; its flood is measured from here. */
  trigger(id: string): void {
    const hazard = this.level?.hazards?.find((h) => h.id === id);
    if (this.disposed || !hazard) return;
    this.setFocus(hazard.segmentIndex);
    this.hazards.force(id);
    this.floodLine.reset();
  }

  /** The segments under a window on the focus, and the worker's work to have them. */
  private syncTiles(): void {
    const { level } = this;
    if (!level) return;
    const focused = segmentFrame(level, this.focus);
    if (!focused) return;
    const mid = focused.path.getPoint(0.5);
    const moved = mid.x !== this.anchor.x || mid.z !== this.anchor.z;
    this.anchor.x = mid.x;
    this.anchor.z = mid.z;
    this.inRun(() => runGameStore(this.ctx.run).hook.getState().setCurrentSegmentIndex(this.focus));

    const half = (PREVIEW_SWE_BUDGET.height * PREVIEW_SWE_BUDGET.cellSize) / 2 + COVER_MARGIN;
    this.wanted = [];
    for (const seg of level.segments) {
      const frame = segmentFrame(level, seg.index);
      if (!frame) continue;
      const a = frame.path.getPoint(0).z;
      const b = frame.path.getPoint(1).z;
      if (Math.min(a, b) <= mid.z + half && Math.max(a, b) >= mid.z - half) this.wanted.push(frame);
    }

    const before = this.pending;
    this.pending = new Map();
    for (const frame of this.wanted) {
      if (this.tiles.get(frame.index)?.key === frame.key) continue;
      this.pending.set(frame.index, frame.key);
      if (before.get(frame.index) !== frame.key) void this.build(frame);
    }
    if (this.pending.size === 0) this.applyTiles(moved);
  }

  /** Tiles that have landed and wait for the rest of their batch. */
  private readonly landed = new Map<string, SegmentMeshBuffers | null>();

  private async build(frame: SegmentFrame): Promise<void> {
    const result = await this.proxy.requestTile(segmentMeshSpec(frame.ctx));
    if (this.disposed) return;
    if (result?.error) console.warn(`[workshop preview] segment ${frame.index} did not build`, result.error);
    // Edited again (or scrolled away) while it built: this tile is of a river that is gone.
    if (this.pending.get(frame.index) !== frame.key) return;
    this.landed.set(frame.key, result?.meshes ?? null);
    this.pending.delete(frame.index);
    if (this.pending.size === 0) this.applyTiles(true);
  }

  /** Swap the segments on screen for the wanted ones, all at once, and restart the water on them. */
  private applyTiles(moved: boolean): void {
    const live = new Set(this.wanted.map((f) => f.index));
    let changed = false;
    this.inRun(() => {
      for (const index of [...this.tiles.keys()]) {
        if (live.has(index)) continue;
        this.tiles.delete(index);
        unregisterSegmentBathymetry(index);
        changed = true;
      }
      for (const frame of this.wanted) {
        if (this.tiles.get(frame.index)?.key === frame.key) continue;
        const meshes = this.landed.get(frame.key) ?? null;
        this.tiles.set(frame.index, { key: frame.key, frame, meshes });
        registerSegmentBathymetry(frame.index, createSegmentBathymetrySource(frame.index, meshes?.bed ?? null));
        changed = true;
      }
      if (changed) publishSegmentFrames(this.wanted.map((f) => buildSegmentFrame(f.index, f.path)));
    });
    this.landed.clear();
    if (changed) this.tilesRevision += 1;
    if (changed || moved) this.warmRestart();
  }

  /** Place the window afresh: the worker fills it with the routed river as it is now. */
  private warmRestart(): void {
    resetSweHostForGrid(this.host);
    this.floodLine.reset();
    this.settle = SETTLE_STEPS;
    this.awaitingField = true;
    this.originX = NaN;
  }

  /**
   * One render frame: `delta` seconds at `speed` × real time. True when a new field landed
   * (`fieldRevision` moved), so the caller redraws the water.
   */
  frame(delta: number, speed: number): boolean {
    if (this.disposed || this.failed || this.tiles.size === 0) return false;
    // Whatever version the host did not make itself, the worker sent: a field of this window and bed.
    const fresh = this.grid.fieldVersion !== this.knownVersion && Number.isFinite(this.originX);
    if (fresh) {
      const { width, height } = PREVIEW_SWE_BUDGET;
      this.floodLine.update(
        { h: this.grid.h, b: this.grid.b, width, height, stillDepth: SWE_MEAN_DEPTH, bankBed: PREVIEW_BANK_BED },
        this.centre,
      );
      this.fieldRevision += 1;
      if (this.awaitingField) {
        this.awaitingField = false;
        this.riverRevision += 1;
      }
    }

    this.accumulator += Math.max(0, delta) * speed;
    let steps = Math.floor(this.accumulator / SIM_DT + 1e-6);
    this.accumulator = Math.max(0, this.accumulator - steps * SIM_DT);
    steps = Math.min(steps, MAX_STEPS_PER_FRAME);
    if (steps === 0 && speed === 0) steps = Math.min(this.settle, SETTLE_STEPS_PER_FRAME);
    this.settle = Math.max(0, this.settle - steps);

    this.inRun(() => {
      const { sim } = this.ctx;
      sim.ctx.segmentIndex = this.focus;
      for (let i = 0; i < steps; i += 1) {
        sim.step();
        this.placeWindow(stepSweHost(this.host, PREVIEW_SWE_BUDGET, null, this.anchor, SIM_DT));
      }
      // No step due: a frame that landed is still uploaded, so a paused preview shows its last one.
      if (steps === 0 && fresh) this.placeWindow(stepSweHost(this.host, PREVIEW_SWE_BUDGET, null, this.anchor, 0));
      presentSweHost(this.host, PREVIEW_SWE_BUDGET);
    });
    this.knownVersion = this.grid.fieldVersion;
    return fresh;
  }

  /** On a moved (or fresh) window: which path column and which sheet height each cell sits at. */
  private placeWindow({ originX, originZ }: { originX: number; originZ: number }): void {
    if (originX === this.originX && originZ === this.originZ) return;
    this.originX = originX;
    this.originZ = originZ;
    this.windowRevision += 1;
    const { width, height, cellSize } = PREVIEW_SWE_BUDGET;
    for (let row = 0; row < height; row += 1) {
      const z = originZ + row * cellSize;
      this.centre[row] = (this.pathXAt(z) - originX) / cellSize;
      for (let x = 0; x < width; x += 1) {
        this.sheetY[row * width + x] = sampleWaterSheetY(originX + x * cellSize, z) ?? NaN;
      }
    }
  }

  /** The centreline's world x at world z, NaN where no segment on screen reaches. */
  private pathXAt(z: number): number {
    const STEPS = 32;
    for (const { path } of this.wanted) {
      let prev = path.getPoint(0);
      for (let i = 1; i <= STEPS; i += 1) {
        const next = path.getPoint(i / STEPS);
        if ((z <= prev.z && z >= next.z) || (z >= prev.z && z <= next.z)) {
          const span = next.z - prev.z;
          return Math.abs(span) < 1e-9 ? prev.x : prev.x + ((next.x - prev.x) * (z - prev.z)) / span;
        }
        prev = next;
      }
    }
    return NaN;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.inRun(() => {
      disposeSweHostRouters(this.host);
      this.grid.dispose();
    });
    this.host.texture?.dispose();
    this.host.flowTexture?.dispose();
    this.proxy.dispose();
    disposeRunContext(this.ctx);
  }
}

/** A preview on a sim worker of its own. Rejects when the worker does not come up. */
export async function openPreviewSession(): Promise<PreviewSession> {
  const [proxy, runtime] = await Promise.all([
    openSimWorkerProxy('preview worker'),
    import('../../systems/hazards/hazardRuntime'),
  ]);
  return new PreviewSession(proxy, runtime.createHazardStepper);
}
