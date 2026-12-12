/**
 * createHeadlessRun.ts — a run with no browser (#556 B.1).
 *
 * Builds what the page builds for the runner on a map, in Node, with no three
 * scene and no React: SimCore and the same systems list the page registers
 * (experience/simSystems.ts), a Rapier world (@dimforge/rapier3d-compat, the
 * library the page's <Physics> wraps) with the player's capsule and the
 * treadmill's hull colliders, the shallow-water field on the shipped WASM with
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
import RAPIER from '@dimforge/rapier3d-compat';
import { PHYSICS, PLAYER_SPAWN, RAFT } from '../../constants/game';
import { WATER_PHYSICS } from '../../constants/waterPhysics';
import { getMapDefinition, type MapRegistryId } from '../../maps/registry';
import { setActiveUserRiver, userRiverMapDefinition, type UserRiver } from '../../systems/map/userRiverSession';
import { ProceduralMapManager } from '../../systems/map/MapSystem';
import { ChunkManager } from '../../systems/map/ChunkManager';
import { buildSegmentFrame, authoredGapT, publishSegmentFrames } from '../../systems/map/segmentFrames';
import { runGameStore, type QualityPreset } from '../../systems/GameState';
import {
  getActiveConditions,
  getActiveLaunchHour,
  initRunSession,
} from '../../systems/journey/runSession';
import type { RunConditions } from '../../systems/journey/runSessionTypes';
import { DEFAULT_FORECAST_INPUTS } from '../../constants/forecast';
import { buildForecastSamples, samplesToForecastByIndex } from '../../systems/map/flowForecast';
import { resetScoreSystemState } from '../../systems/score/ScoreSystem';
import { initSplitRecordingListener } from '../../systems/ghost/SplitRecorder';
import { setSegmentFlow } from '../../systems/water/segmentFlow';
import { sampleSweStage } from '../../systems/water/sweStageProbe';
import { loadHazardRuntime } from '../../systems/hazards/hazardSimSystem';
import { resolveRespawnSegment } from '../../systems/survival';
import { getMapSurvivalMetadata } from '../../maps/survivalMetadata';
import { CLEAR_WEATHER } from '../../systems/GameState';
import { createSimSystems } from '../../experience/simSystems';
import { createRapierWorldSimSystem } from '../../physics/rapierWorldSimSystem';
import { createRunnerSimSystem } from '../../vehicles/RunnerVehicle/runnerSimSystem';
import { createRunnerPhysicsState } from '../../vehicles/RunnerVehicle/hooks/runnerPhysicsState';
import { createVehicleTunerSimSystem, type TunedBody } from '../../systems/vehicle/vehicleTunerSimSystem';
import { createRaftSimSystem, type RaftSimSystem } from '../../vehicles/RaftVehicle/raftSimSystem';
import { createRaftCameraState, type RaftCameraState } from '../../vehicles/RaftVehicle/raftCameraSync';
import { RAFT_HULL_COLLIDERS } from '../../vehicles/RaftVehicle/raftHull';
import { RAFT_COLLISION_GROUPS, swimmerWorldBinding } from '../../vehicles/swimmer/swimmerBody';
import { createSwimmerSimSystem, type SwimmerSimSystem } from '../../vehicles/swimmer/swimmerSimSystem';
import { computeShelfTrigger, type ShelfTrigger } from '../../vehicles/utils/shelfLaunch';
import { setProceduralSeedOverride, getProceduralBaseSeed, setVehicleOverride } from '../../utils/runContext';
import { createRunContext, disposeRunContext, type RunContext } from '../core/RunContext';
import { enterRun, withRun } from '../core/runScope';
import type { RapierBody, RapierNamespace, RapierWorld } from '../../physics/rapierTypes';
import { ObstacleWorld, SegmentWorld } from './segmentWorld';
import { createHeadlessWater, type HeadlessWater } from './headlessWater';
import { defaultHeadlessVehicle, type HeadlessVehicle } from './vehicle';
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import type { InputSource } from '../../input/InputHub';

export interface HeadlessRunOptions {
  mapId: MapRegistryId;
  /** The run's launch hour (default: the saved preference's, i.e. the page default). */
  launchHour?: number;
  /** The day's conditions (weather script, melt); missing fields take the defaults. */
  conditions?: Partial<RunConditions>;
  /** Procedural base seed (`?seed=`; a replay's ghost carries one). */
  seed?: number;
  /** SWE budget preset (`?quality=`); the page default is medium. */
  quality?: QualityPreset;
  /** The WASM module, when the caller already holds one (a browser worker must: it cannot read files). */
  native?: WatershedNativeModule;
  /**
   * A player's river to run in place of the map's level (the Workshop's Verify river). `mapId` is
   * then its backing map, as on the page: its id, fallback progression and default vehicle.
   */
  river?: UserRiver;
  /**
   * Mount the page's static obstacle colliders (the pooled rocks and logs, `ObstacleWorld`).
   * Default off: the B pin touches none, and a run through the authored centreline does not
   * reach them. A pilot that leaves the centreline does.
   */
  obstacleColliders?: boolean;
  /**
   * The vehicle (default: the map's own when it allows only one — the delta's raft — else the
   * runner). The raft runs main-thread physics, the page's `?physicsWorker=0` path: the page's
   * default hands the body to the Rapier worker, which steps the same raft system and water force
   * one frame behind (RaftVehicle.tsx).
   */
  vehicle?: HeadlessVehicle;
}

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
  readonly world: RAPIER.World;
  readonly rapier: typeof RAPIER;
  readonly body: RAPIER.RigidBody;
  readonly camera: THREE.PerspectiveCamera;
  readonly chunk: ChunkManager;
  readonly segmentWorld: SegmentWorld;
  /** The static obstacle colliders, when `obstacleColliders` is on. */
  readonly obstacles: ObstacleWorld | null;
  readonly water: HeadlessWater;
  readonly native: WatershedNativeModule;
  readonly runnerState: ReturnType<typeof createRunnerPhysicsState>;
  /** The vehicle this run drives. */
  readonly vehicle: HeadlessVehicle;
  /** The raft's SimCore system (its state: stamina, tipping, buoyancy), on a raft run. */
  readonly raft: RaftSimSystem | null;
  /** Capsize, swim, reboard, portage (#624 A), on a raft run: the swimmer's body while in the water. */
  readonly swimmer: SwimmerSimSystem | null;
  /** The raft camera's follow state, on a raft run. */
  readonly raftCamera: RaftCameraState | null;
  /** The page's clock for a stepped run: frames taken, and R3F's `elapsedTime` after the last. */
  readonly clock: { frame: number; simTimeSec: number; elapsed: number };
  /** The source stepHeadless last registered with the hub. */
  input: InputSource | null;
  /** Set once the treadmill reports the map's end. */
  finish: HeadlessFinish | null;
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
 * RaftVehicle.tsx's body: dynamic, damped, the hull's two cuboids (raftHull.ts) at density 1
 * (`WATER_PHYSICS.RAFT_BODY_MASS`, ~2.6 kg — the water force is scaled to it, #617 A) with the
 * hull's restitution and slick, `Min`-combined friction; then the mount effect's spawn placement
 * and its small upward kick.
 */
function createRaftBody(world: RAPIER.World): RAPIER.RigidBody {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic());
  const [x, y, z] = PLAYER_SPAWN.position;
  body.setTranslation({ x, y, z }, false);
  body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, false);
  body.setLinearDamping(WATER_PHYSICS.LINEAR_DAMPING);
  body.setAngularDamping(WATER_PHYSICS.ANGULAR_DAMPING);
  body.userData = { isPlayer: true };
  for (const c of RAFT_HULL_COLLIDERS) {
    const desc = RAPIER.ColliderDesc.cuboid(c.halfExtents[0], c.halfExtents[1], c.halfExtents[2])
      .setTranslation(c.position[0], c.position[1], c.position[2])
      .setRestitution(RAFT.HULL_RESTITUTION)
      .setFriction(RAFT.HULL_FRICTION)
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setCollisionGroups(RAFT_COLLISION_GROUPS);
    world.createCollider(desc, body);
  }
  // mountRaftSession: at spawn, then a nudge off whatever it was created on.
  body.setTranslation({ x, y, z }, true);
  body.applyImpulse({ x: 0, y: 2, z: 0 }, true);
  return body;
}

/** <Physics gravity={[0, PHYSICS.GRAVITY, 0]}> with the library's defaults (react-three-rapier). */
function createWorld(): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: PHYSICS.GRAVITY, z: 0 });
  const p = world.integrationParameters;
  p.numSolverIterations = 4;
  p.numInternalPgsIterations = 1;
  p.normalizedAllowedLinearError = 0.001;
  p.minIslandSize = 128;
  p.maxCcdSubsteps = 1;
  p.normalizedPredictionDistance = 0.002;
  p.contact_natural_frequency = 30;
  world.lengthUnit = 1;
  return world;
}

/** RunnerVehicle.tsx's body: dynamic, damped, one capsule collider. */
function createPlayerBody(world: RAPIER.World): RAPIER.RigidBody {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic());
  const [x, y, z] = PLAYER_SPAWN.position;
  body.setTranslation({ x, y, z }, false);
  body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, false);
  body.setLinearDamping(0.35);
  body.setAngularDamping(0.9);
  body.userData = { isPlayer: true };
  const collider = world.createCollider(RAPIER.ColliderDesc.capsule(0.4, 0.5), body);
  collider.setFriction(0.04);
  collider.setRestitution(0.15);
  body.setTranslation({ x, y, z }, true);
  return body;
}

// run-state: session — `RAPIER.init()` once per process
let rapierReady: Promise<void> | null = null;

/** `RAPIER.init()` once per process. The compat build warns about its own call signature (the page's `useRapier` init does too); a campaign log is not the place for it. */
function initRapier(): Promise<void> {
  rapierReady ??= (async () => {
    const warn = console.warn;
    console.warn = (...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].startsWith('using deprecated parameters')) return;
      warn(...args);
    };
    try {
      await RAPIER.init();
    } finally {
      console.warn = warn;
    }
  })();
  return rapierReady;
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
  await initRapier();
  const native = options.native ?? (await loadNodeNative());
  // The map's hazards are a lazy chunk; frame 0 must not race it (the page's readiness gate).
  // Loaded before the build: everything after this is synchronous, inside the run.
  await loadHazardRuntime();
  // A fresh run is a clean state by construction: nothing a previous run left needs resetting.
  const ctx = createRunContext(`headless:${options.mapId}`);
  const run = withRun(ctx.run, () => buildHeadlessRun(ctx, options, native));
  // The last run created is the active one (a single-run test reads its modules directly).
  enterRun(ctx.run);
  return run;
}

function buildHeadlessRun(ctx: RunContext, options: HeadlessRunOptions, native: WatershedNativeModule): HeadlessRun {
  const quality = options.quality ?? 'medium';
  const map = options.river ? userRiverMapDefinition(options.river, options.mapId) : getMapDefinition(options.mapId);
  // The run's session resolves its map through the active river (runSession.getRunMap), as the page's does.
  setActiveUserRiver(options.river ?? null);
  const vehicle = options.vehicle ?? defaultHeadlessVehicle(options.mapId);
  const store = runGameStore(ctx.run).hook;
  const { sim, events } = ctx;

  store.getState().setSettings({ quality });
  setVehicleOverride(vehicle);
  store.getState().setVehicleType(vehicle);
  setProceduralSeedOverride(options.seed ?? null);

  // --- The run, as handleStart starts it ----------------------------------
  initRunSession({
    mapId: options.mapId,
    launchHour: options.launchHour,
    conditions: options.conditions,
    placedCacheIds: [],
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
  const world = createWorld();
  const body = vehicle === 'raft' ? createRaftBody(world) : createPlayerBody(world);
  const camera = createCamera();
  const runnerState = createRunnerPhysicsState();
  const shelfTriggerRef: { current: ShelfTrigger | null } = { current: null };
  const segmentWorld = new SegmentWorld(world, RAPIER);
  const obstacles = options.obstacleColliders ? new ObstacleWorld(world, RAPIER) : null;

  // --- The treadmill ------------------------------------------------------
  const mapManager = new ProceduralMapManager(map.levelData, map.fallbackProgression, {}, map.continuation ?? null);
  let finish: HeadlessFinish | null = null;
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
    // TrackManager's effect on the active set: the pooled obstacles follow the live segments.
    obstacles?.sync(active);
  };
  const publishFrames = () => {
    publishSegmentFrames(
      chunk.getActiveSegments().map((s) => buildSegmentFrame(
          s.id,
          s.segmentPath,
          mapManager.getChunkConfig?.(s.id)?.safeZone,
          authoredGapT(mapManager.getChunkConfig?.(s.id)),
        )),
    );
  };

  const checkJourneyComplete = (index: number) => {
    if (journeyHandled.has(index)) return;
    const cfg = mapManager.getChunkConfig?.(index);
    if (cfg?.journeyComplete) journeyHandled.add(index);
    if (cfg?.journeyComplete && !store.getState().isJourneyComplete) {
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
    // RaftVehicle's mount: the waterfall shelf's trigger from segment 14's spawn point.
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
  const eventQueue = new RAPIER.EventQueue(false);
  sim.register(
    createRapierWorldSimSystem((dt) => {
      world.timestep = dt;
      world.step(eventQueue);
    }),
  );
  // One vehicle is mounted at a time (VehicleMount): the runner's step, or the raft's.
  let raft: RaftSimSystem | null = null;
  let swimmer: SwimmerSimSystem | null = null;
  if (vehicle === 'raft') {
    raft = createRaftSimSystem({
      getBody: () => body as unknown as RapierBody,
      shelfLaunchFiredRef: { current: false },
      shelfTriggerRef,
      worker: null,
    });
    // mountRaftSession: the tipping reset's first safe position is the spawn.
    raft.state.tippingState.current.lastSafePosition.copy(body.translation());
    sim.register(raft);
    swimmer = createSwimmerSimSystem(swimmerWorldBinding(RAPIER, world, () => body as unknown as RapierBody));
    sim.register(swimmer);
  } else {
    sim.register(
      createRunnerSimSystem({
        world: world as unknown as RapierWorld,
        rapier: RAPIER as unknown as RapierNamespace,
        getBody: () => body as unknown as RapierBody,
        camera,
        vehicleState: runnerState,
        shelfLaunchFiredRef: { current: false },
        shelfTriggerRef: { current: null },
      }),
    );
  }
  // TrackManager's `useVehicleTunerSim` (#577 A.2): the tuner right after the vehicle step.
  sim.register(
    createVehicleTunerSimSystem({
      world: world as unknown as RapierWorld,
      rapier: RAPIER as unknown as RapierNamespace,
      getBody: () => body as unknown as TunedBody,
      isRaft: () => vehicle === 'raft',
    }),
  );
  sim.ctx.water.stageAt = sampleSweStage;
  sim.ctx.game = { state: () => store.getState() };

  // The page's mount effect: score / ghost recording / split recorder reset, the sim clock to zero.
  resetScoreSystemState();

  const run: HeadlessRun = {
    ctx,
    options,
    map,
    world,
    rapier: RAPIER,
    body,
    camera,
    chunk,
    segmentWorld,
    obstacles,
    water,
    native,
    runnerState,
    vehicle,
    raft,
    swimmer,
    raftCamera: vehicle === 'raft' ? createRaftCameraState() : null,
    clock: { frame: 0, simTimeSec: 0, elapsed: 0 },
    input: null,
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
        water.dispose();
        obstacles?.dispose();
        segmentWorld.dispose();
        chunk.dispose();
      });
      world.free();
      // Dropping the run is the whole reset: its frames, beds, erosion, recorders, store and core go with it.
      disposeRunContext(ctx);
    },
  };
  return run;
}
