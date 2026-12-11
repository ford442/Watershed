/**
 * workerSweSim — a `SweSim` whose solver runs in the sim worker (#455 Phase A).
 *
 * Same contract as the WGSL backend's CPU mirror (WgslSweSim.ts): readers see
 * h / u / w / b as stable Float32Arrays on the main thread. Each published
 * frame is copied into the mirror and its buffer handed straight back to the
 * worker — readers such as gpu-chores hold `h` across awaits, so the mirror must
 * never be a buffer that gets transferred away. `fieldVersion` bumps when a
 * frame lands (one message hop after `step()`), and on `scroll()`.
 *
 *   step():   queued addSurface ops ride along, applied in order before the step;
 *             the frame brings the packed flow texture (`packSurface`) and the
 *             step's shortfall (`takeShortfall`) back with the field
 *   scroll(): same shift applied to the mirror at once (TS twin, bit-exact)
 *   commitBed(): a copy of `b` is transferred; the mirror keeps its own
 *   Frames published before the worker saw the latest scroll or bed commit are
 *   discarded, so the mirror never pairs a field with a window or bed it was
 *   not computed on.
 *
 * The worker steps exactly the stream of commands the main-thread stepper would
 * see, so the field is the same field — it just arrives a message later.
 *
 * Phase B: the router lives in the worker, so the frame loop routes through
 * `scrollRouted` / `stepRouted` (the chain index rides along; the worker derives
 * the edge and the entering-cell state) and places the window with `setOrigin`
 * so the worker's force lookups use the frame's origin.
 */
import type { SweSim, SweStepInput } from '../systems/water/sweSim';
import { SWE_REST_INFLOW, scrollField, scrollTexels, type SweInflow } from '../systems/water/sweScroll';
import { SIM_FRAME_SURFACE_CHANNELS, viewSimFrame } from './SimFrame';
import type { SimWorkerProxy } from './createSimWorkerProxy';
import type { SimRoute, SimScrollFill, SimVoiceListener } from './simWorkerProtocol';
import { sanitizeBed } from '../systems/water/sweBedGuard';
import type { Cells, Metres } from '../systems/water/wasmUnits';

/** A `SweSim` whose solver, router and force sampling live in the sim worker. */
export interface WorkerSweSim extends SweSim {
  readonly backend: 'wasm-worker';
  readonly proxy: SimWorkerProxy;
  readonly gridId: number;
  /**
   * `scroll()` with the routed fill evaluated in the worker. `requireRouted`
   * scrolls only when a routed state exists (a freshly placed window). The
   * new window origin rides on the same message.
   */
  scrollRouted(
    shiftX: number,
    shiftZ: number,
    route: SimRoute,
    requireRouted: boolean,
    originX: number,
    originZ: number,
  ): void;
  /** `step()` with `edgeEta` (and on a tidal segment `downEta`) from the worker's router, which then advances by `input.dt`. */
  stepRouted(input: SweStepInput, route: SimRoute, listener?: SimVoiceListener | null): void;
  /** Tell the worker where cell (0, 0) is; posts only on change. */
  setOrigin(originX: number, originZ: number): void;
}

export function isWorkerSweSim(sim: SweSim | null): sim is WorkerSweSim {
  return sim !== null && sim.backend === 'wasm-worker' && 'stepRouted' in sim;
}

export function createWorkerSweSim(
  proxy: SimWorkerProxy,
  width: Cells,
  height: Cells,
  dx: Metres,
): WorkerSweSim {
  const count = width * height;
  const gridId = proxy.allocateGridId();

  const mirror = new Float32Array(4 * count);
  const h = mirror.subarray(0, count);
  const u = mirror.subarray(count, 2 * count);
  const w = mirror.subarray(2 * count, 3 * count);
  const b = mirror.subarray(3 * count, 4 * count);
  // The flow texture's bytes as the worker packed them; the DataTexture's backing store.
  const packed = new Float32Array(SIM_FRAME_SURFACE_CHANNELS * count);

  let surface: number[] = [];
  let shortfall = 0;
  let epoch = 0;
  let fieldVersion = 0;
  let disposed = false;
  // The routed entering-cell state the worker last reported (mirror fill only).
  let reportedInflow: SweInflow | null = null;
  let placedX = Number.NaN;
  let placedZ = Number.NaN;

  const takeSurface = () => {
    const ops = surface;
    surface = [];
    return ops;
  };

  proxy.post({ type: 'CONFIGURE', gridId, width, height, dx });
  const unsubscribe = proxy.onFrame(gridId, (frame) => {
    // Taken before a scroll / bed commit the mirror already has: drop it.
    if (!disposed && frame.epoch === epoch && frame.width === width && frame.height === height) {
      const planes = viewSimFrame(frame.buffer, count);
      h.set(planes.eta);
      u.set(planes.u);
      w.set(planes.w);
      packed.set(planes.surface);
      if (frame.bed) b.set(planes.b);
      fieldVersion += 1;
    }
    // Counted even for a discarded frame: the worker integrated (or failed to
    // integrate) that time whichever window the mirror is in now.
    if (!disposed && Number.isFinite(frame.shortfall) && frame.shortfall > 0) shortfall += frame.shortfall;
    if (!disposed) reportedInflow = frame.inflow;
    proxy.returnFrame(frame.buffer);
  });

  const clampShift = (shiftX: number, shiftZ: number): [number, number] | null => {
    if (!Number.isFinite(shiftX) || !Number.isFinite(shiftZ)) return null;
    const sx = Math.max(-width, Math.min(width, Math.trunc(shiftX)));
    const sz = Math.max(-height, Math.min(height, Math.trunc(shiftZ)));
    return sx === 0 && sz === 0 ? null : [sx, sz];
  };

  const postScroll = (
    sx: number,
    sz: number,
    fill: SimScrollFill,
    mirrorFill: SweInflow | null,
    origin?: { x: number; z: number },
  ) => {
    proxy.post({ type: 'SCROLL', gridId, surface: takeSurface(), shiftX: sx, shiftZ: sz, fill, origin });
    // The mirror moves at once; the next frame (same epoch) replaces all of it,
    // so the fill here is only what shows until then.
    if (mirrorFill) {
      scrollField({ h, u, w, b }, width, height, sx, sz, mirrorFill);
      scrollTexels(packed, width, height, SIM_FRAME_SURFACE_CHANNELS, sx, sz);
    }
    epoch += 1;
    fieldVersion += 1;
  };

  return {
    backend: 'wasm-worker',
    proxy,
    gridId,
    width,
    height,
    dx,
    h,
    u,
    w,
    b,
    get fieldVersion() {
      return fieldVersion;
    },
    commitBed() {
      if (disposed) return 0;
      const repaired = sanitizeBed(b);
      const copy = b.slice();
      proxy.post({ type: 'COMMIT_BED', gridId, b: copy }, [copy.buffer]);
      epoch += 1;
      return repaired;
    },
    addSurface(index, amount) {
      // Finite at the door (#533): the worker applies these unchecked.
      if (!Number.isInteger(index) || index < 0 || index >= count || !Number.isFinite(amount)) return;
      surface.push(index, amount);
    },
    takeShortfall() {
      const owed = shortfall;
      shortfall = 0;
      return owed;
    },
    packSurface() {
      return packed;
    },
    scroll(shiftX, shiftZ, inflow = SWE_REST_INFLOW) {
      if (disposed) return;
      const shift = clampShift(shiftX, shiftZ);
      if (!shift) return;
      const fill = { eta: inflow.eta, u: inflow.u, w: inflow.w };
      postScroll(shift[0], shift[1], { kind: 'inflow', inflow: fill }, fill);
    },
    scrollRouted(shiftX, shiftZ, route, requireRouted, originX, originZ) {
      if (disposed) return;
      const shift = clampShift(shiftX, shiftZ);
      if (!shift) return;
      placedX = originX;
      placedZ = originZ;
      const mirrorFill = reportedInflow ?? (requireRouted ? null : SWE_REST_INFLOW);
      postScroll(
        shift[0],
        shift[1],
        { kind: 'routed', route: { chainIndex: route.chainIndex }, requireRouted },
        mirrorFill,
        { x: originX, z: originZ },
      );
    },
    setOrigin(originX, originZ) {
      if (disposed || (Object.is(originX, placedX) && Object.is(originZ, placedZ))) return;
      placedX = originX;
      placedZ = originZ;
      proxy.post({ type: 'ORIGIN', gridId, originX, originZ });
    },
    step(input: SweStepInput) {
      if (disposed) return;
      proxy.post({
        type: 'STEP',
        gridId,
        surface: takeSurface(),
        input: { ...input, events: input.events.slice() },
      });
    },
    stepRouted(input: SweStepInput, route: SimRoute, listener?: SimVoiceListener | null) {
      if (disposed) return;
      // The worker's router supplies both edges; a caller's never cross.
      const { edgeEta: _ignored, downEta: _ignoredTide, ...rest } = input;
      proxy.post({
        type: 'STEP',
        gridId,
        surface: takeSurface(),
        input: { ...rest, events: input.events.slice() },
        // Everything the worker's router needs this step: the director's weather
        // and any hazard release are set on it before it advances, exactly as
        // the main-thread router is (#578 A — the weather used to be dropped here).
        route: {
          chainIndex: route.chainIndex,
          ...(route.weather !== undefined ? { weather: route.weather } : {}),
          ...(route.release ? { release: route.release } : {}),
          ...(route.advance !== undefined ? { advance: route.advance } : {}),
        },
        // The river voice's listener (riverVoiceFrame.ts), while a voice is connected.
        ...(listener ? { listener } : {}),
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      proxy.post({ type: 'DISPOSE_GRID', gridId });
    },
  };
}
