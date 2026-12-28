/**
 * simWorkerProtocol — typed messages between the main thread and the sim
 * worker (#455). Same style as physics/rapierWorkerProtocol.ts.
 *
 * Phase A: the worker owns the SWE grid and its WASM instance. The main thread
 * still decides *when* to step and with what (dt, events), so the command
 * stream — and therefore the field — is the one `createWasmSweSim` would
 * compute on the main thread. Commands are applied strictly in order.
 *
 * Phase B: the worker also owns the river router (ROUTER; STEP / SCROLL name
 * the player's chain segment and the worker derives the routed edge and the
 * entering-cell inflow) and the water forces (FORCES from the main thread;
 * HULL over a MessagePort from the Rapier worker — hullLinkProtocol.ts).
 *
 * Phase C (one module per session): the heightfield chores (CHORES) run here
 * too, so a WebGL session never instantiates `watershed_native` on the main
 * thread.
 *
 * #487 Phase B: a treadmill segment's meshes are built here (BUILD_TILE →
 * TILE): the WASM terrain tile plus the TS mesh builders, posted back as
 * transferred attribute arrays, so the main thread only wraps them.
 *
 * #597 B: an authored pack's GLB is parsed here too (PARSE_GLB → GLB): the GLB
 * container, the meshopt decode and the accessor copies (assets/glbParse.ts),
 * posted back as transferred arrays the main thread wraps (assets/glbBuild.ts).
 */
import type { SweEventCall, SweStepInput } from '../systems/water/sweSim';
import type { SweInflow } from '../systems/water/sweScroll';
import type { RoutingReach } from '../systems/map/routingReach';
import type { RouterRelease, RouterWeather, RoutingForecast } from '../systems/water/riverRouter';
import type { SimFrame } from './SimFrame';
import type { HeightfieldSummary } from '../rendering/gpuChores/heightfieldSummary';
import type { SegmentMeshBuffers, SegmentMeshSpec } from '../terrain/segmentMeshBuild';
import type { ParsedGlb } from '../assets/glbParse';

/**
 * Queued `addSurface` calls as flat (index, amount) pairs, applied in order
 * before the command they ride on — the same order `applyDisturbances` adds
 * them on the main-thread path, so the sums round identically.
 */
export type SurfaceOps = number[];

export interface SimStepPayload extends Omit<SweStepInput, 'events'> {
  events: SweEventCall[];
}

/**
 * Routing for one STEP / SCROLL: the player's position on the routed chain
 * (`routingChainIndex`, null off the chain). The worker evaluates the edge
 * BEFORE advancing its router, exactly as the main-thread frame does.
 */
export interface SimRoute {
  chainIndex: number | null;
  /**
   * STEP only: the WeatherDirector's river weather for this step, set on the
   * worker's router before it advances (the main-thread frame does the same).
   * Absent = keep the weather the router has.
   */
  weather?: RouterWeather | null;
  /**
   * STEP only: a hazard's release joining the chain this step (#578 A), set on
   * the worker's router with the weather, before it advances. Absent = none.
   */
  release?: RouterRelease | null;
  /**
   * STEP only: seconds the router advances — the step's new time, which is
   * `input.dt` less any re-queued shortfall the main thread's clocks already
   * counted (#533, sweHost.ts `fieldDebt`). Absent = `input.dt`.
   */
  advance?: number;
}

/**
 * Where the river voice listens from, on a STEP (riverVoiceFrame.ts): the camera's
 * XZ, heading and velocity, and its height over the still-water sheet (the main
 * thread knows the sheet; the worker subtracts η). Present only while a voice is
 * connected (CONNECT_VOICE); the worker then posts a VoiceFrame on that port after
 * the step.
 */
export interface SimVoiceListener {
  x: number;
  z: number;
  fx: number;
  fz: number;
  vx: number;
  vz: number;
  heightAboveSheet: number;
  /** Splashes for the voice alone, added to the field's (voiceListener.addVoiceSplash). */
  splashLeft?: number;
  splashRight?: number;
}

/** What cells entering on a SCROLL take. */
export type SimScrollFill =
  | { kind: 'inflow'; inflow: SweInflow }
  /**
   * The routed state at `chainIndex` (rest when unrouted). `requireRouted`: a
   * freshly placed window is only filled when a routed state exists — the
   * epoch still advances either way, so the mirror stays in step.
   */
  | { kind: 'routed'; route: SimRoute; requireRouted: boolean };

export type SimWorkerCommand =
  | {
      type: 'INIT';
      /**
       * Page-resolved, stamped URLs of the glue and the wasm (`resolvePublicAsset`).
       * The worker's own location is its script, not the page, so it cannot find
       * public/ by itself.
       */
      assets: { glue: string; wasm: string };
      /**
       * The page's WASM init deadline (`resolveWasmInitTimeoutMs`, #502 C). The
       * worker is created with no query, so it cannot read `?wasmInitTimeout=`.
       */
      timeoutMs: number;
      /** `?wasmTrapTest=1` (wasmTrap.ts): call the Debug-only `ws_trapTest` after bind. */
      trapTest?: boolean;
      /**
       * The wasm's bytes, fetched by the page at boot (#554 B.4) and transferred
       * here, so the worker does not fetch `assets.wasm` a second time. Absent
       * when the page's prefetch failed or was not there: the worker fetches it.
       */
      wasmBytes?: ArrayBuffer;
    }
  | { type: 'CONFIGURE'; gridId: number; width: number; height: number; dx: number }
  | { type: 'COMMIT_BED'; gridId: number; b: Float32Array }
  /** World XZ of cell (0, 0). Rides on SCROLL too, so a hull lookup never pairs the new index frame with the old origin. */
  | { type: 'ORIGIN'; gridId: number; originX: number; originZ: number }
  | {
      type: 'SCROLL';
      gridId: number;
      surface: SurfaceOps;
      shiftX: number;
      shiftZ: number;
      fill: SimScrollFill;
      origin?: { x: number; z: number } | undefined;
    }
  | {
      type: 'STEP';
      gridId: number;
      surface: SurfaceOps;
      input: SimStepPayload;
      route?: SimRoute;
      listener?: SimVoiceListener;
    }
  | { type: 'RETURN_FRAME'; buffer: ArrayBuffer }
  | { type: 'DISPOSE_GRID'; gridId: number }
  /**
   * (Re)build the session's router — a new run or launch hour. Independent of
   * the grid: a quality change keeps it, as on the main thread. `H` / `g` rate
   * the routed discharge as an edge stage.
   */
  | {
      type: 'ROUTER';
      reach: RoutingReach;
      launchHour: number;
      forecast: RoutingForecast;
      H: number;
      g: number;
    }
  | { type: 'DISPOSE_ROUTER' }
  /**
   * Water forces for `count` bodies (simForces.ts wire format), sampled on grid
   * `gridId` at this origin — or on no grid (the authored flow) when that grid
   * is not live. Posted after the frame's STEP, so it reads the stepped field.
   * `samples` is transferred and comes back holding the results.
   */
  | {
      type: 'FORCES';
      seq: number;
      gridId: number;
      originX: number;
      originZ: number;
      count: number;
      samples: Float64Array;
    }
  /** One end of the Rapier worker's hull link (hullLinkProtocol.ts). */
  | { type: 'CONNECT_PHYSICS'; port: MessagePort }
  /**
   * One end of the river voice's frame channel; the other is the AudioWorklet's
   * (riverVoiceWorklet.ts). After each STEP that carries a listener the worker
   * posts a VoiceFrame (VOICE_FRAME_FLOATS floats) on it — straight to the audio
   * thread, never through the page. A second CONNECT_VOICE replaces the first.
   */
  | { type: 'CONNECT_VOICE'; port: MessagePort }
  | { type: 'DISCONNECT_VOICE' }
  /** Heightfield chore summary (gpuChores/heightfieldSummary.ts) of grid `gridId`'s live h. */
  | { type: 'CHORES'; seq: number; gridId: number; thumbWidth: number; thumbHeight: number }
  /** Build a segment's canyon / collision / wall / water meshes on the worker's terrain tile (#487 B). */
  | { type: 'BUILD_TILE'; seq: number; spec: SegmentMeshSpec }
  /**
   * Parse one pack GLB (#597 B, assets/glbParse.ts): `bytes` is a copy the worker
   * may consume; `levels` is the manifest's LOD count. Answered by GLB with the
   * same seq. Async on the worker (the meshopt decoder instantiates once), and
   * independent of every grid / router command, so its answer may overtake them.
   */
  | { type: 'PARSE_GLB'; seq: number; bytes: ArrayBuffer; levels: number }
  /**
   * One end of the trace channel (#559 D, debug/trace/traceWorkerSide.ts):
   * handled by simWorker.ts before the core — even while the module boots, so
   * a `?trace=1` page aligns the worker's clock from the start.
   */
  | { type: 'TRACE_CONNECT'; port: MessagePort }
  /**
   * `?simThread=1` (#661 A): load the sim-thread host from `hostUrl` and give it `port`, where the
   * page talks to it (sim/thread/). Also handled by simWorker.ts; the core never sees it.
   */
  | { type: 'SIM_THREAD_CONNECT'; port: MessagePort; hostUrl: string };

export interface SimTileResult {
  seq: number;
  /** Null when the build threw; the caller builds on the main thread instead. */
  meshes: SegmentMeshBuffers | null;
  /**
   * The segment's packed placements (`terrain/placement.ts`, #487 D), built on
   * the tile the meshes came from; null when the spec asked for none or the
   * placement build threw (the main thread then builds them itself).
   */
  placements: ArrayBuffer | null;
  /**
   * The segment's `LevelPhysicsPlan` (#657 A), built from the hull and placements
   * above; null when the spec asked for none or either build threw.
   */
  physicsPlan: ArrayBuffer | null;
  error?: string;
  buildMicros: number;
}

export interface SimGlbResult {
  seq: number;
  /** Null when the parse threw; `unsupported` then says whether GLTFLoader should take the file. */
  parsed: ParsedGlb | null;
  unsupported?: boolean;
  error?: string;
  parseMicros: number;
}

export interface SimForceResult {
  seq: number;
  count: number;
  /** `count * FORCE_RESULT_STRIDE` values — the request's buffer, reused. */
  results: Float64Array;
  /** Native calls the batch took. */
  calls: number;
  computeMicros: number;
}

export type SimWorkerResponse =
  | { type: 'READY'; abi: number }
  | { type: 'FRAME'; frame: SimFrame }
  | ({ type: 'FORCES' } & SimForceResult)
  /** `summary` is null when `gridId` is not the live grid. */
  | { type: 'CHORES'; seq: number; summary: HeightfieldSummary | null }
  | ({ type: 'TILE' } & SimTileResult)
  | ({ type: 'GLB' } & SimGlbResult)
  | { type: 'ERROR'; error: string; fatal: boolean };

export interface SimWorkerLike {
  postMessage(message: SimWorkerCommand, transfer?: Transferable[]): void;
  terminate?(): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<SimWorkerResponse>) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  /** A message that could not be deserialized — fatal, like `'error'`. */
  addEventListener(type: 'messageerror', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<SimWorkerResponse>) => void): void;
  removeEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  removeEventListener(type: 'messageerror', listener: (event: MessageEvent) => void): void;
}
