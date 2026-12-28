/**
 * simWorkerCore — the sim worker's command handler, without the worker (#455).
 *
 * Pure over (module, post): `simWorker.ts` wires it to `self`, the parity test
 * drives it directly against the real binary. The grid is `createWasmSweSim` —
 * the exact stepper the main-thread path runs — so given the same command
 * stream the worker computes the same field, bit for bit.
 *
 * Phase B adds what only fed or read that field on the main thread:
 * - the river router (`createRiverRouter` on this module): STEP / SCROLL carry
 *   the player's chain index, the worker evaluates the routed edge before
 *   advancing, like the main-thread frame;
 * - water forces (`simForces.ts`), for the main thread's bodies (FORCES) and
 *   for the Rapier worker's hull over its MessagePort (HULL), both sampled on
 *   the live grid at the origin the main thread last placed it at.
 */
import { telemetryNowMs } from '../utils/wallClock';
import type { WatershedNativeModule } from '../systems/water/wasmAbi';
import { createWasmSweSim, type SweSim } from '../systems/water/sweSim';
import { SWE_REST_INFLOW, type SweInflow } from '../systems/water/sweScroll';
import { createRiverRouter, routedEdgeInflow, type RiverRouter } from '../systems/water/riverRouter';
import type { SWEFlowGrid } from '../systems/water/sampleSWEFlow';
import { simFrameByteLength, viewSimFrame } from './SimFrame';
import {
  FORCE_RESULT_STRIDE,
  FORCE_SAMPLE_STRIDE,
  computeSimForces,
  createSimForceBatch,
  type SimForceBatch,
} from './simForces';
import type { HullLinkPort, HullLinkToPhysics, HullLinkToSim } from './hullLinkProtocol';
import {
  type SimRoute,
  type SimWorkerCommand,
  type SimWorkerResponse,
  type SurfaceOps,
} from './simWorkerProtocol';
import { createNativeChoreHost } from '../rendering/gpuChores/watershedHost';
import { summarizeHeightfield } from '../rendering/gpuChores/heightfieldSummary';
import { contextFromSpec } from '../terrain/segmentMeshBuild';
import { buildSegmentMeshBuffers, segmentMeshTransferables } from '../terrain/segmentMeshAssemble';
import { buildSegmentPlacements } from '../terrain/placement';
import { placementTransferables } from '../terrain/placement/format';
import { buildSegmentPhysicsPlan } from '../physics/levelWorld/planBuilder';
import { planTransferables } from '../physics/levelWorld/planFormat';
import { computeVoiceFrame, createVoiceFrame } from './riverVoiceFrame';
import { GlbUnsupportedError, parseGlb, parsedGlbTransferables } from '../assets/glbParse';
import { loadMeshoptDecoder } from '../assets/meshoptDecoder';
import { traceEnd, traceName, traceStart } from '../debug/trace/traceProbe';

/** The worker's parse of one pack GLB (#597 B.3), on the sim worker's trace track. */
const PARSE_GLB_SPAN = traceName('parse-glb-worker', 'assets');
import { ROUTING_NOMINAL_DISCHARGE } from '../systems/water/riverRouter';

/** Spare frame buffers kept for reuse; two cover the in-flight + next frame. */
const FRAME_POOL_LIMIT = 2;

export interface SimWorkerCore {
  handle(command: SimWorkerCommand): void;
  dispose(): void;
}

type PhysicsPort = HullLinkPort<HullLinkToSim, HullLinkToPhysics>;

interface RouterState {
  router: RiverRouter | null;
  H: number;
  g: number;
}

export function createSimWorkerCore(
  wasm: WatershedNativeModule,
  post: (response: SimWorkerResponse, transfer?: Transferable[]) => void,
  now: () => number = telemetryNowMs,
): SimWorkerCore {
  let sim: SweSim | null = null;
  let gridId = -1;
  let epoch = 0;
  // The bed differs from what the main thread last committed: a scroll moved
  // it or an authored braid carved it. Only then does a frame carry `b` (#467).
  let bedDirty = true;
  let frameIndex = 0;
  let frameBytes = 0;
  // World XZ of the live grid's cell (0, 0); NaN until the main thread places it.
  let originX = Number.NaN;
  let originZ = Number.NaN;
  const pool: ArrayBuffer[] = [];
  const routing: RouterState = { router: null, H: 1, g: 9.80665 };
  let lastInflow: SweInflow | null = null;
  let forceBatch: SimForceBatch | null = null;
  let forceScratch = new Float64Array(0);
  let physicsPort: PhysicsPort | null = null;
  // The river voice's frame channel (CONNECT_VOICE): its other end is on the audio thread.
  let voicePort: MessagePort | null = null;
  const voiceFrame = createVoiceFrame();
  const choreHost = createNativeChoreHost(() => wasm);

  const live =(id: number): SweSim | null => (sim && id === gridId ? sim : null);

  const applySurface = (grid: SweSim, surface: SurfaceOps) => {
    for (let i = 0; i + 1 < surface.length; i += 2) grid.addSurface(surface[i]!, surface[i + 1]!);
  };

  const routedAt = (route: SimRoute | undefined) => {
    if (!route) return null;
    const routed = routedEdgeInflow(routing.router, route.chainIndex, routing.H, routing.g);
    lastInflow = routed?.inflow ?? null;
    return routed;
  };

  const flowGridAt = (x: number, z: number): SWEFlowGrid | null => {
    if (!sim || !Number.isFinite(x) || !Number.isFinite(z)) return null;
    return {
      h: sim.h,
      u: sim.u,
      w: sim.w,
      b: sim.b,
      width: sim.width,
      height: sim.height,
      cellSize: sim.dx,
      originX: x,
      originZ: z,
    };
  };

  /** Forces for `count` samples, written back over `samples` (results are shorter). */
  const forcesInPlace = (grid: SWEFlowGrid | null, samples: Float64Array, count: number) => {
    const n = Math.max(0, Math.min(count, Math.floor(samples.length / FORCE_SAMPLE_STRIDE)));
    forceBatch ??= createSimForceBatch(wasm);
    if (forceScratch.length < n * FORCE_RESULT_STRIDE) forceScratch = new Float64Array(n * FORCE_RESULT_STRIDE);
    const stats = computeSimForces(wasm, forceBatch, grid, samples, n, forceScratch, now);
    samples.set(forceScratch.subarray(0, n * FORCE_RESULT_STRIDE));
    return { n, ...stats };
  };

  const onHull = (event: MessageEvent<HullLinkToSim>) => {
    const message = event.data;
    if (message?.type !== 'HULL' || !physicsPort) return;
    try {
      const { computeMicros } = forcesInPlace(flowGridAt(originX, originZ), message.sample, 1);
      physicsPort.postMessage(
        { type: 'HULL_FORCE', seq: message.seq, result: message.sample, computeMicros },
        [message.sample.buffer],
      );
    } catch (error) {
      post({ type: 'ERROR', error: error instanceof Error ? error.message : String(error), fatal: true });
    }
  };

  const disconnectPhysics = () => {
    physicsPort?.removeEventListener('message', onHull);
    physicsPort?.close?.();
    physicsPort = null;
  };

  const publish = (grid: SweSim, computeMicros: number, meanDepth: number) => {
    const buffer = pool.pop() ?? new ArrayBuffer(frameBytes);
    const planes = viewSimFrame(buffer, grid.width * grid.height);
    planes.eta.set(grid.h);
    planes.u.set(grid.u);
    planes.w.set(grid.w);
    // The flow texture's bytes, packed here from the heap (#533): the main
    // thread copies them into its mirror and runs no per-cell loop.
    planes.surface.set(grid.packSurface(meanDepth));
    const bed = bedDirty;
    if (bed) planes.b.set(grid.b);
    bedDirty = false;
    frameIndex += 1;
    post(
      {
        type: 'FRAME',
        frame: {
          gridId,
          frameIndex,
          epoch,
          width: grid.width,
          height: grid.height,
          computeMicros,
          backend: 'wasm-worker',
          inflow: lastInflow,
          bed,
          shortfall: grid.takeShortfall(),
          buffer,
        },
      },
      [buffer],
    );
  };

  /** A VoiceFrame from the field just stepped, straight to the audio thread (riverVoiceFrame.ts). */
  const postVoiceFrame = (grid: SweSim, command: Extract<SimWorkerCommand, { type: 'STEP' }>) => {
    const listener = command.listener;
    if (!voicePort || !listener) return;
    const chain = command.route?.chainIndex;
    const routed = routing.router && chain != null ? routing.router.dischargeInto(chain) : ROUTING_NOMINAL_DISCHARGE;
    computeVoiceFrame(
      voiceFrame,
      {
        h: grid.h,
        u: grid.u,
        w: grid.w,
        b: grid.b,
        width: grid.width,
        height: grid.height,
        dx: grid.dx,
        originX: command.input.originX,
        originZ: command.input.originZ,
        H: command.input.H,
        g: command.input.g,
      },
      listener,
      { dt: command.input.dt, discharge: routed, dischargeRef: ROUTING_NOMINAL_DISCHARGE, surface: command.surface },
    );
    // A copy (structured clone, 256 bytes): the scratch frame is reused next step.
    voicePort.postMessage(voiceFrame);
  };

  const disconnectVoice = () => {
    voicePort?.close();
    voicePort = null;
  };

  const disposeGrid = () => {
    sim?.dispose();
    sim = null;
    originX = Number.NaN;
    originZ = Number.NaN;
  };

  const disposeRouter = () => {
    routing.router?.dispose();
    routing.router = null;
    lastInflow = null;
  };

  /**
   * PARSE_GLB (#597 B): async only for the decoder's first instantiation; the parse itself is
   * one synchronous pass. Never fatal: a failed or unsupported parse answers `parsed: null`
   * and the page decodes that pack itself.
   */
  const parseGlbCommand = (command: Extract<SimWorkerCommand, { type: 'PARSE_GLB' }>) => {
    void loadMeshoptDecoder().then(
      (decoder) => {
        const t0 = now();
        const traced = traceStart();
        try {
          const parsed = parseGlb(command.bytes, command.levels, decoder);
          traceEnd(PARSE_GLB_SPAN, traced);
          post(
            { type: 'GLB', seq: command.seq, parsed, parseMicros: Math.round((now() - t0) * 1000) },
            parsedGlbTransferables(parsed),
          );
        } catch (error) {
          traceEnd(PARSE_GLB_SPAN, traced);
          post({
            type: 'GLB',
            seq: command.seq,
            parsed: null,
            unsupported: error instanceof GlbUnsupportedError,
            error: error instanceof Error ? error.message : String(error),
            parseMicros: Math.round((now() - t0) * 1000),
          });
        }
      },
      (error: unknown) => {
        post({
          type: 'GLB',
          seq: command.seq,
          parsed: null,
          error: `meshopt decoder failed to load: ${error instanceof Error ? error.message : String(error)}`,
          parseMicros: 0,
        });
      },
    );
  };

  const buildTile = (command: Extract<SimWorkerCommand, { type: 'BUILD_TILE' }>) => {
    const t0 = now();
    try {
      const ctx = contextFromSpec(command.spec);
      const meshes = buildSegmentMeshBuffers(ctx);
      // #487 D: the props ride along, built on the same tile inputs. A failed
      // placement build is not a failed tile: the main thread builds them.
      let placements: ArrayBuffer | null = null;
      if (ctx.placement) {
        try {
          placements = buildSegmentPlacements(ctx, ctx.placement);
        } catch {
          placements = null;
        }
      }
      let physicsPlan: ArrayBuffer | null = null;
      if (ctx.physics && (placements || !ctx.placement)) {
        try {
          physicsPlan = buildSegmentPhysicsPlan(ctx, ctx.physics, meshes.collision, placements);
        } catch {
          physicsPlan = null;
        }
      }
      post(
        { type: 'TILE', seq: command.seq, meshes, placements, physicsPlan, buildMicros: Math.round((now() - t0) * 1000) },
        [...segmentMeshTransferables(meshes), ...placementTransferables(placements), ...planTransferables(physicsPlan)],
      );
    } catch (error) {
      // Not fatal: the main thread builds this segment itself.
      post({
        type: 'TILE',
        seq: command.seq,
        meshes: null,
        placements: null,
        physicsPlan: null,
        error: error instanceof Error ? error.message : String(error),
        buildMicros: Math.round((now() - t0) * 1000),
      });
    }
  };

  return {
    handle(command) {
      switch (command.type) {
        case 'INIT':
          post({ type: 'READY', abi: wasm.getVersion() });
          return;
        case 'CONFIGURE':
          disposeGrid();
          sim = createWasmSweSim(wasm, command.width, command.height, command.dx);
          gridId = command.gridId;
          epoch = 0;
          bedDirty = true;
          frameIndex = 0;
          frameBytes = simFrameByteLength(command.width * command.height);
          pool.length = 0;
          return;
        case 'COMMIT_BED': {
          const grid = live(command.gridId);
          if (!grid) return;
          if (command.b.length === grid.b.length) {
            grid.b.set(command.b);
            // The main thread's mirror holds exactly this bed now.
            bedDirty = false;
          }
          epoch += 1;
          return;
        }
        case 'ORIGIN':
          if (!live(command.gridId)) return;
          originX = command.originX;
          originZ = command.originZ;
          return;
        case 'SCROLL': {
          const grid = live(command.gridId);
          if (!grid) return;
          applySurface(grid, command.surface);
          if (command.fill.kind === 'inflow') {
            grid.scroll(command.shiftX, command.shiftZ, command.fill.inflow);
          } else {
            const routed = routedAt(command.fill.route);
            if (routed || !command.fill.requireRouted) {
              grid.scroll(command.shiftX, command.shiftZ, routed?.inflow ?? SWE_REST_INFLOW);
            }
          }
          if (command.origin) {
            originX = command.origin.x;
            originZ = command.origin.z;
          }
          // Always: the mirror advanced its epoch when it posted this.
          epoch += 1;
          bedDirty = true;
          return;
        }
        case 'STEP': {
          const grid = live(command.gridId);
          if (!grid) return;
          // Main-thread order: edge from the router's current state, then advance.
          const routed = routedAt(command.route);
          if (command.route) {
            if (command.route.weather !== undefined) routing.router?.setWeather(command.route.weather);
            routing.router?.setRelease(command.route.release ?? null);
            routing.router?.advance(command.route.advance ?? command.input.dt);
          }
          applySurface(grid, command.surface);
          // A braid (kind 2) raises `b` inside the solver; the mirror needs it.
          if (command.input.events.some((e) => e.kind === 2)) bedDirty = true;
          const t0 = now();
          grid.step(
            command.route
              ? {
                  ...command.input,
                  edgeEta: routed?.edgeEta,
                  ...(routed?.downEta === undefined ? {} : { downEta: routed.downEta }),
                }
              : command.input,
          );
          publish(grid, Math.round((now() - t0) * 1000), command.input.H);
          postVoiceFrame(grid, command);
          return;
        }
        case 'RETURN_FRAME':
          if (command.buffer.byteLength === frameBytes && pool.length < FRAME_POOL_LIMIT) {
            pool.push(command.buffer);
          }
          return;
        case 'DISPOSE_GRID':
          if (command.gridId === gridId) disposeGrid();
          return;
        case 'ROUTER':
          disposeRouter();
          routing.router = createRiverRouter(wasm, command.reach, command.launchHour, {
            forecast: command.forecast,
          });
          routing.H = command.H;
          routing.g = command.g;
          return;
        case 'DISPOSE_ROUTER':
          disposeRouter();
          return;
        case 'FORCES': {
          const grid = live(command.gridId) ? flowGridAt(command.originX, command.originZ) : null;
          const { n, calls, computeMicros } = forcesInPlace(grid, command.samples, command.count);
          post(
            { type: 'FORCES', seq: command.seq, count: n, results: command.samples, calls, computeMicros },
            [command.samples.buffer],
          );
          return;
        }
        case 'CONNECT_VOICE':
          disconnectVoice();
          voicePort = command.port;
          return;
        case 'DISCONNECT_VOICE':
          disconnectVoice();
          return;
        case 'CONNECT_PHYSICS':
          disconnectPhysics();
          physicsPort = command.port as unknown as PhysicsPort;
          physicsPort.addEventListener('message', onHull);
          physicsPort.start?.();
          return;
        case 'BUILD_TILE':
          buildTile(command);
          return;
        case 'PARSE_GLB':
          parseGlbCommand(command);
          return;
        case 'CHORES': {
          const grid = live(command.gridId);
          if (!grid) {
            post({ type: 'CHORES', seq: command.seq, summary: null });
            return;
          }
          // grid.h is a view on this module's heap: the host reads it in place.
          const summary = summarizeHeightfield(
            choreHost, grid.h, grid.width, grid.height,
            command.thumbWidth, command.thumbHeight, true,
          );
          post(
            { type: 'CHORES', seq: command.seq, summary },
            [summary.histogram.buffer, summary.thumb.values.buffer],
          );
          return;
        }
      }
    },
    dispose() {
      disposeGrid();
      disposeRouter();
      disconnectPhysics();
      disconnectVoice();
      forceBatch?.dispose();
      forceBatch = null;
      pool.length = 0;
    },
  };
}
