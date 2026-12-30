/**
 * createHeadlessRun.ts — a run with no browser (#556 B.1).
 *
 * Builds what the page builds for the runner on a map, in Node, with no three
 * scene and no React: SimCore and the same systems list the page registers
 * (experience/simSystems.ts), the physics host the page steps
 * (createPhysicsHost: a Rapier world with a LevelPhysicsWorld in it) with the
 * player's body, the shallow-water field on the shipped WASM with
 * its router, and the chunk treadmill (MapSystem + ChunkManager +
 * segmentMeshBuild). `stepHeadless` (stepHeadless.ts) advances it frame by
 * frame the way `stepScripted` advances the page.
 *
 * Run state (#593). Every piece of state a run has — SimCore, the event bus,
 * the input hub, the run session, the segment frames, the bathymetry registry,
 * the game store, the recorders — lives in the run's context (`run.ctx`), not
 * in the process. So one process holds any number of headless runs at once:
 * each is built inside its own run, `stepHeadless` enters it for its frames,
 * and `run.dispose()` drops it. Reading a run's state from outside a step —
 * its splits, its store — goes through `readHeadless(run, fn)` (or `withRun`);
 * the last run created or stepped is also left active, which is what a test
 * that drives a single run reads.
 *
 * App code imports it in one place only: the Workshop's Verify river worker
 * (#611 B, scripts/check-dependency-direction.mjs), which hands in the WASM it
 * loaded itself (`options.native`) and a player river (`options.river`). The
 * Node loader (nativeNode.ts: fs, the file's own URL) is a dynamic import taken
 * only when no module is given, so a browser bundle never evaluates it.
 */
import * as THREE from 'three';
// Node and workers have no boot to wait for: the levels are there from the start.
import '../../maps/levelsSync';
import { getMapDefinition } from '../../maps/registry';
import { setActiveUserRiver, userRiverMapDefinition } from '../../systems/map/userRiverSession';
import { ProceduralMapManager } from '../../systems/map/MapSystem';
import { ChunkManager } from '../../systems/map/ChunkManager';
import { buildSegmentFrame, authoredGapT, publishSegmentFrames } from '../../systems/map/segmentFrames';
import { runGameStore } from '../../systems/GameState';
import { pinRunQuality } from '../../systems/session/sessionStore';
import {
  getActiveConditions,
  getActiveLaunchHour,
  initRunSession,
} from '../../systems/journey/runSession';
import { DEFAULT_FORECAST_INPUTS } from '../../constants/forecast';
import { buildForecastSamples, samplesToForecastByIndex } from '../../systems/map/flowForecast';
import { resetScoreSystemState } from '../../systems/score/ScoreSystem';
import { initSplitRecordingListener } from '../../systems/ghost/SplitRecorder';
import { armRunRecording, installRunRecorder } from '../../systems/runRecord/RunRecorder';
import { setSegmentFlow } from '../../systems/water/segmentFlow';
import { sampleSweFlowAt, sampleSweStage } from '../../systems/water/sweStageProbe';
import { loadHazardRuntime } from '../../systems/hazards/hazardSimSystem';
import { loadLessonRuntime } from '../../systems/lessons/lessonSimSystem';
import { resolveRespawnSegment } from '../../systems/survival';
import { getMapSurvivalMetadata } from '../../maps/survivalMetadata';
import { CLEAR_WEATHER } from '../../systems/GameState';
import { createSimSystems } from '../../experience/simSystems';
import { attachHandoffContinuation, type HandoffPlan } from '../../systems/journey/journeyContinuity';
import type { MapRegistryId } from '../../maps/registry';
import { createPhysicsHost, disposePhysicsHost } from '../../physics/createPhysicsHost';
import type { LevelPhysicsWorld } from '../../physics/levelWorld/LevelPhysicsWorld';
import { loadRapier, type Rapier, type RapierPhysicsWorld, type RapierRigidBody } from '../../physics/rapierModule';
import { createPhysicsEventsSimSystem, createRapierWorldSimSystem } from '../../physics/rapierWorldSimSystem';
import { createRunnerPhysicsState } from '../../vehicles/RunnerVehicle/hooks/runnerPhysicsState';
import { createVortexSimSystem } from '../../systems/water/vortexSimSystem';
import { createVehicleTunerSimSystem, type TunedBody } from '../../systems/vehicle/vehicleTunerSimSystem';
import { standAtSegmentStart } from '../../systems/map/respawnPoint';
import { computeShelfTrigger, type ShelfTrigger } from '../../vehicles/utils/shelfLaunch';
import { setProceduralSeedOverride, getProceduralBaseSeed, setVehicleOverride } from '../../utils/runContext';
import { createRunContext, disposeRunContext, type RunContext } from '../core/RunContext';
import { enterRun, withRun } from '../core/runScope';
import type { RapierBody, RapierNamespace, RapierWorld } from '../../physics/rapierTypes';
import { SegmentWorld } from './segmentWorld';
import { createHeadlessWater, type HeadlessWater } from './headlessWater';
import { defaultHeadlessVehicle } from './vehicle';
import { HEADLESS_BODY, mountHeadlessVehicle, type HeadlessVehicle } from './vehicleRigs';
import type { HeadlessRunOptions } from './headlessRunOptions';
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import type { InputSource } from '../../input/InputHub';
import type { VehicleKind } from '../../vehicles/vehicleKind';
import { VEHICLES } from '../../vehicles/registry';

// The options live beside this file (the module cap); importers keep reading them from here.
export type { HeadlessRunOptions };

/** How a headless run's treadmill ended, if it did. */
export interface HeadlessFinish {
  /** The segment whose `journeyComplete` the run reached. */
  segmentIndex: number;
  /** Sim steps at that moment. */
  stepIndex: number;
}

export interface HeadlessRun {
  /** The run's own state (#593): its sim, events, input and every module slot. */
  readonly ctx: RunContext;
  readonly options: Readonly<HeadlessRunOptions>;
  readonly map: ReturnType<typeof getMapDefinition>;
  readonly world: RapierPhysicsWorld;
  readonly rapier: Rapier;
  readonly body: RapierRigidBody;
  readonly camera: THREE.PerspectiveCamera;
  readonly chunk: ChunkManager;
  readonly segmentWorld: SegmentWorld;
  /** The level's bodies: floors, rocks, debris, breakables (the class the page steps). */
  readonly level: LevelPhysicsWorld;
  readonly water: HeadlessWater;
  readonly native: WatershedNativeModule;
  readonly runnerState: ReturnType<typeof createRunnerPhysicsState>;
  /** The vehicle this run drives. */
  readonly vehicle: VehicleKind;
  /** The raft's SimCore system (its state: stamina, tipping, buoyancy), on a raft run. */
  readonly raft: HeadlessVehicle['raft'];
  /** The kayak's SimCore system (#659; its boulders), on a kayak run. */
  readonly kayak: HeadlessVehicle['kayak'];
  /** Capsize, swim, reboard, portage (#624 A), on a floating vehicle: the swimmer's body while in the water. */
  readonly swimmer: HeadlessVehicle['swimmer'];
  /** The vehicle's camera follow, once a frame after SimCore. */
  follow(): void;
  /** The page's clock for a stepped run: frames taken, and R3F's `elapsedTime` after the last. */
  readonly clock: { frame: number; simTimeSec: number; elapsed: number };
  /** The source stepHeadless last registered with the hub. */
  input: InputSource | null;
  /** Set once the treadmill reports the map's end. */
  finish: HeadlessFinish | null;
  /** The map the treadmill is in: `options.mapId` until a seamless handoff. */
  readonly activeMapId: MapRegistryId;
  /** TrackManager's `handoffToMap`: run on into `plan`'s map without resetting the treadmill. */
  handoffToMap(options: { nextMapId: MapRegistryId; plan: HandoffPlan }): boolean;
  /** Mount the treadmill / erosion changes the frames queued (see `stepHeadless`'s `commitEvery`). */
  commit(): void;
  /** True once something queued a pool or erosion change `commit` has not applied. */
  dirty: boolean;
  dispose(): void;
}

/** R3F's default `<Canvas camera={{ position: [0, 10, -10], fov: 75 }}>` (boot/RendererBoot.tsx). */
function createCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000);
  camera.position.set(0, 10, -10);
  camera.updateMatrixWorld();
  return camera;
}

/**
 * The Node loader (nativeNode.ts), for a caller that hands no module in. Its specifier is a value,
 * not a literal, on purpose: vite-node (vitest, `pnpm campaign`) resolves it at run time like any
 * import, while the browser bundle (the Verify river worker, which always passes `native`) and the
 * app's type program never pull in a module that needs fs and Node's types.
 */
const NODE_NATIVE_LOADER = './nativeNode';
async function loadNodeNative(): Promise<WatershedNativeModule> {
  const mod = (await import(/* @vite-ignore */ NODE_NATIVE_LOADER)) as { loadHeadlessNative(): Promise<WatershedNativeModule> };
  return mod.loadHeadlessNative();
}

export async function createHeadlessRun(options: HeadlessRunOptions): Promise<HeadlessRun> {
  const rapier = await loadRapier();
  const native = options.native ?? (await loadNodeNative());
  // The map's hazards are a lazy chunk; frame 0 must not race it (the page's readiness gate).
  // Loaded before the build: everything after this is synchronous, inside the run.
  await loadHazardRuntime();
  await loadLessonRuntime();
  // A fresh run is a clean state by construction: nothing a previous run left needs resetting.
  const ctx = createRunContext(`headless:${options.mapId}`);
  const run = withRun(ctx.run, () => buildHeadlessRun(ctx, options, native, rapier));
  // The last run created is the active one (a single-run test reads its modules directly).
  enterRun(ctx.run);
  return run;
}

function buildHeadlessRun(ctx: RunContext, options: HeadlessRunOptions, native: WatershedNativeModule, rapier: Rapier): HeadlessRun {
  const quality = options.quality ?? 'medium';
  const map = options.river ? userRiverMapDefinition(options.river, options.mapId) : getMapDefinition(options.mapId);
  // The run's session resolves its map through the active river (runSession.getRunMap), as the page's does.
  setActiveUserRiver(options.river ?? null);
  const vehicle = options.vehicle ?? defaultHeadlessVehicle(options.mapId);
  const store = runGameStore(ctx.run).hook;
  const { sim, events } = ctx;

  pinRunQuality(quality);
  setVehicleOverride(vehicle);
  store.getState().setVehicleType(vehicle);
  setProceduralSeedOverride(options.seed ?? null);
  // Before the session starts: its first reset begins the record. Installing is per realm and
  // idempotent; arming is per run, so a run that does not record keeps no log.
  installRunRecorder();
  armRunRecording(options.recordRun ?? false);

  // --- The run, as handleStart starts it ----------------------------------
  initRunSession({
    mapId: options.mapId,
    launchHour: options.launchHour,
    conditions: options.conditions,
    placedCacheIds: options.placedCacheIds ?? [],
    ...(options.loadoutId !== undefined ? { loadoutId: options.loadoutId } : {}),
    journeyMode: 'single',
  });
  const game = store.getState();
  game.setCurrentSegmentIndex(map.startIndex);
  game.setRespawnSegmentIndex(map.startIndex);
  game.setWaterfallGravityMultiplier(1.0);
  store.setState({ currentBiome: map.initialBiome, isPaused: false });
  game.setWeather(CLEAR_WEATHER);
  // A first run's flow is the module default until a segment is entered (resetRunSession, which
  // sets a map's own, runs on a restart only).
  setSegmentFlow(1, 0);

  // --- Physics ------------------------------------------------------------
  const physics = createPhysicsHost(rapier);
  const { world, level } = physics;
  const body = HEADLESS_BODY[vehicle](rapier, world);
  level.trackPlayer(body);
  const camera = createCamera();
  const runnerState = createRunnerPhysicsState();
  const shelfTriggerRef: { current: ShelfTrigger | null } = { current: null };
  const segmentWorld = new SegmentWorld();

  // --- The treadmill ------------------------------------------------------
  const mapManager = new ProceduralMapManager(map.levelData, map.fallbackProgression, {}, map.continuation ?? null);
  let finish: HeadlessFinish | null = null;
  let activeMapId = options.mapId;
  let dirty = false;
  const journeyHandled = new Set<number>();
  // `chunk` is assigned before initializePool, which calls back into these.
  // eslint-disable-next-line prefer-const
  let chunk: ChunkManager;

  const syncPool = () => {
    const active = chunk.getActiveSegments();
    const live = new Set(active.map((s) => s.id));
    for (const id of segmentWorld.ids()) if (!live.has(id)) segmentWorld.unmount(id);
    for (const segment of active) {
      if (segmentWorld.has(segment)) continue;
      const slipperiness = (mapManager.getChunkConfig?.(segment.id)?.slipperiness ?? 0) + (segment.slipperinessAdd ?? 0);
      segmentWorld.mount(segment, slipperiness);
    }
  };
  const publishFrames = () => {
    publishSegmentFrames(
      chunk.getActiveSegments().map((s) => buildSegmentFrame(
          s.id,
          s.segmentPath,
          mapManager.getChunkConfig?.(s.id)?.safeZone,
          authoredGapT(mapManager.getChunkConfig?.(s.id)),
          s.setPiece,
        )),
    );
  };

  const checkJourneyComplete = (index: number) => {
    if (journeyHandled.has(index)) return;
    const cfg = mapManager.getChunkConfig?.(index);
    if (cfg?.journeyComplete) journeyHandled.add(index);
    if (cfg?.journeyComplete && !store.getState().isJourneyComplete) {
      if (options.onSeamlessHandoff) {
        options.onSeamlessHandoff({ segmentIndex: index, fromMapId: activeMapId });
        // The journey's last map has no next one: the callee completes it instead.
        if (store.getState().isJourneyComplete) finish = { segmentIndex: index, stepIndex: sim.ctx.stepIndex };
        return;
      }
      finish = { segmentIndex: index, stepIndex: sim.ctx.stepIndex };
      // The page's non-seamless finish also commits the timed best to storage; a headless run keeps none.
      store.getState().setJourneyComplete();
    }
  };

  chunk = new ChunkManager({
    mapManager,
    reachSegments: null,
    // The day's 24 h forecast from the launch hour: segment i takes hour i's flow state (FlowForecast → TrackManager).
    forecastByIndex: samplesToForecastByIndex(
      buildForecastSamples({
        ...DEFAULT_FORECAST_INPUTS,
        temperature: getActiveConditions().temperature,
        snowpackIndex: getActiveConditions().snowpackIndex,
        horizonHours: 24,
        startHour: getActiveLaunchHour(),
      }),
    ),
    startIndex: map.startIndex,
    proceduralBaseSeed: getProceduralBaseSeed(),
    callbacks: {
      onPoolChange: () => {
        publishFrames();
        dirty = true;
      },
      onBiomeChange: (biome) => {
        store.setState({ currentBiome: biome });
      },
      onSegmentEnter: (index) => {
        const entered = chunk.getActiveSegments().find((s) => s.id === index);
        const flowSpeed = entered?.flowSpeed ?? 1.0;
        const cfg = mapManager.getChunkConfig?.(index);
        const slipperiness = (cfg?.slipperiness ?? 0) + (entered?.slipperinessAdd ?? 0);
        setSegmentFlow(flowSpeed, slipperiness);
        events.emit('segment-enter', {
          segmentIndex: index,
          flowSpeed,
          gravityMultiplier: entered?.gravityMultiplier,
          slipperiness,
          segmentState: entered?.segmentState ?? 'Normal',
          surviveBonus: entered?.surviveBonus ?? 0,
          washedOutGap: Boolean(entered?.washedOutGap),
          forceVehicle: cfg?.forceVehicle ?? null,
        });
        checkJourneyComplete(index);
      },
      onSegmentGenerated: (index) => checkJourneyComplete(index),
    },
  });

  // The store-writing half of the page's segment events (useExperienceLifecycle), as plain handlers.
  const offs = [
    events.on('segment-enter', (detail) => {
      const state = store.getState();
      const index = detail.segmentIndex;
      state.setCurrentSegmentIndex(index);
      const survivalMeta = getMapSurvivalMetadata(options.mapId);
      state.setRespawnSegmentIndex(resolveRespawnSegment(survivalMeta.checkpoints ?? [], index));
      if (detail.gravityMultiplier !== undefined) state.setWaterfallGravityMultiplier(detail.gravityMultiplier);
      else if (index === 14) state.setWaterfallGravityMultiplier(1.45);
      else if (index === 15) state.setWaterfallGravityMultiplier(1.0);
      else if (index >= 23 && index <= 29) state.setWaterfallGravityMultiplier(1.2);
      else if (index === 30) state.setWaterfallGravityMultiplier(1.0);
    }),
    events.on('segment-spawn', ({ segmentIndex, spawnPoint }) => {
      store.getState().setSpawnPoint(segmentIndex, spawnPoint);
    }),
    events.on('segment-spawns', ({ points }) => {
      if (Object.keys(points).length > 0) store.getState().setSpawnPoints(points);
    }),
    events.on('watershed-run-reset', () => sim.reset()),
    // The page's useLessonHost: a taught reach carries the player back, and finishes on its last beat.
    events.on('lesson-rewind', ({ segmentIndex }) => {
      standAtSegmentStart(body, store.getState().spawnPoints, segmentIndex);
    }),
    events.on('lessons-finished', () => {
      if (store.getState().isJourneyComplete) return;
      finish = { segmentIndex: store.getState().currentSegmentIndex, stepIndex: sim.ctx.stepIndex };
      store.getState().setJourneyComplete();
    }),
    // RunnerVehicle's and RaftVehicle's mounts: the waterfall shelf's trigger from segment 14's spawn point.
    events.on('segment-spawn', ({ segmentIndex, spawnPoint }) => {
      if (segmentIndex === 14) shelfTriggerRef.current = computeShelfTrigger(spawnPoint);
    }),
  ];
  initSplitRecordingListener();

  chunk.initializePool();
  syncPool();
  dirty = false;

  // --- Water --------------------------------------------------------------
  const water = createHeadlessWater(native, quality, body as unknown as RapierBody, vehicle);

  // --- SimCore: the page's list, the world step, the runner ----------------
  const stages = {
    isStageEnabled: () => true,
    setStageFailure: (_stage: string, error: unknown) => {
      throw error instanceof Error ? error : new Error(String(error));
    },
  };
  for (const system of createSimSystems(stages)) sim.register(system);
  sim.register(createRapierWorldSimSystem(physics));
  sim.register(createPhysicsEventsSimSystem(level));
  // One vehicle is mounted at a time (VehicleMount).
  const rig = mountHeadlessVehicle(vehicle, { sim, world, rapier, body, camera, native, runnerState, shelfTriggerRef });
  // TrackManager's `useVehicleTunerSim` (#577 A.2): the tuner right after the vehicle step.
  sim.register(
    createVehicleTunerSimSystem({
      world: world as unknown as RapierWorld,
      rapier: rapier as unknown as RapierNamespace,
      getBody: () => (VEHICLES[vehicle].tuned ? (body as unknown as TunedBody) : null),
      floats: () => VEHICLES[vehicle].floats,
    }),
  );
  // TrackManager's `useVortexSim`: an authored whirlpool's pull, over the same treadmill.
  sim.register(
    createVortexSimSystem({
      getBody: () => body as unknown as RapierBody,
      getSegments: () => chunk.getActiveSegments(),
    }),
  );
  sim.ctx.water.stageAt = sampleSweStage;
  sim.ctx.water.flowAt = sampleSweFlowAt;
  sim.ctx.game = { state: () => store.getState() };

  // The page's mount effect: score / ghost recording / split recorder reset, the sim clock to zero.
  resetScoreSystemState();

  const run: HeadlessRun = {
    ctx,
    options,
    map,
    world,
    rapier,
    body,
    camera,
    chunk,
    segmentWorld,
    level,
    water,
    native,
    runnerState,
    vehicle,
    raft: rig.raft,
    kayak: rig.kayak,
    swimmer: rig.swimmer,
    follow: rig.follow,
    clock: { frame: 0, simTimeSec: 0, elapsed: 0 },
    input: null,
    get activeMapId() {
      return activeMapId;
    },
    handoffToMap({ nextMapId, plan }) {
      attachHandoffContinuation(mapManager, plan);
      activeMapId = nextMapId;
      return true;
    },
    get finish() {
      return finish;
    },
    set finish(next) {
      finish = next;
    },
    get dirty() {
      return dirty;
    },
    set dirty(next) {
      dirty = next;
    },
    commit() {
      withRun(ctx.run, () => {
        if (dirty) {
          syncPool();
          dirty = false;
        }
        segmentWorld.refreshErosion();
      });
    },
    dispose() {
      if (ctx.run.disposed) return;
      withRun(ctx.run, () => {
        for (const off of offs) off();
        rig.dispose();
        water.dispose();
        segmentWorld.dispose();
        chunk.dispose();
        disposePhysicsHost(physics);
      });
      // Dropping the run is the whole reset: its frames, beds, erosion, recorders, store and core go with it.
      disposeRunContext(ctx);
    },
  };
  return run;
}
