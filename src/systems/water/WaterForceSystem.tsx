/**
 * WaterForceSystem — the page's host of SimCore's `water` (waterSimSystem.ts).
 *
 * The step (the SWE window, then buoyancy and drag on the hull) is the
 * system's, on SimCore's clock, the same on a page and headless (#682 B1). What
 * is here is what a page has and a headless run does not: which backend this
 * session steps on (the sim worker by default, src/sim/, #455) and the
 * demotions when a worker or WGSL init fails, the grid the quality budget
 * sizes, the textures FlowingWater displaces by, uploaded once a frame, and the
 * debug readout.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { WATER_FRAME_PRIORITY } from '../../constants/framePriority';
import { WATER_LEVEL } from '../../constants/game';
import type { WatershedNativeModule } from './wasmAbi';
import { getWasm } from './wasmLoader';
import { createWasmSweSim, type SweSim } from './sweSim';
import {
  demoteSweSimBackendToWasm,
  demoteSweSimBackendToWasmMain,
  resolveSweSimBackendDecision,
} from './sweBackend';
import { getSimWorkerProxy, type SimWorkerProxy } from '../../sim/createSimWorkerProxy';
import { createWorkerSweSim } from '../../sim/workerSweSim';
import { createSimForceRequests, type SimForceRequests } from '../../sim/simForceRequests';
import { getSessionGpuDevice } from '../../rendering/gpuChores/device';
import { setSWEActiveBudget, updateSWEHeightFieldSnapshot, clearSWEHeightField } from './SWEHeightField';
import { sweBudgetForQuality } from './sweQuality';
import { clearSWEBedSnapshot } from './sweBedDebug';
import { useQualityPreset } from '../session/sessionStore';
import { queryFlags } from '../../config/queryFlags';
import {
  registerVehicleWaterBody,
  setSweReadiness,
  setWaterForceSystemActive,
  type WaterForceBody,
} from './WaterForceRegistry';
import { setSWEStatus } from './sweStatus';
import { bindChoreWasm, bindHeightfieldChoreWorker } from '../../rendering/gpuChores';
import { FALLBACK_FLOW_DIR, stagedWaterLevel } from './sampleSWEFlow';
import { SWE_FLOW_CHANNELS } from './sweSurfaceField';
import { createSweHostState, disposeSweHostRouters, presentSweHost, resetSweHostForGrid } from './sweHost';
import type { ForceTarget } from './waterForceBridge';
import { createWaterSimSystem, type WaterSimSystem } from './waterSimSystem';
import type { VehicleRigidBodyRef } from '../../experience/types';
import { setDebugTap } from '../../debug/debugTaps';
import { runSimCore } from '../../sim/core/SimCore';
import type { VehicleKind } from '../../vehicles/vehicleKind';

interface WaterForceSystemProps {
  vehicleRef: React.RefObject<VehicleRigidBodyRef | null>;
  vehicleType?: VehicleKind;
}

export function WaterForceSystem({ vehicleRef, vehicleType = 'runner' }: WaterForceSystemProps) {
  const wasmRef = useRef<WatershedNativeModule | null>(null);
  // The field half's state (sweHost.ts): grid, textures, window, bed, routers.
  const hostRef = useRef(createSweHostState());
  const statusRef = useRef<'loading' | 'ready' | 'fallback'>('loading');
  // Set once the sim worker is READY: from then on forces run there, not here.
  const simProxyRef = useRef<SimWorkerProxy | null>(null);
  const forceRequestsRef = useRef<SimForceRequests<ForceTarget> | null>(null);
  const waterRef = useRef<WaterSimSystem | null>(null);
  const [wasmReady, setWasmReady] = useState(false);
  const mountedRef = useRef(false);
  const [debugGlobals] = useState(() => queryFlags().debugGlobals);

  // The main-thread module — loaded only when this session's stepper is on
  // this thread (`wasm-main`: `?simWorker=0`, no Worker, a failed worker
  // handshake, or a failed WGSL init). A sim-worker boot never instantiates
  // it here, and a native-WebGPU boot does not either: one module per session.
  const loadMainWasm = useCallback(() => {
    getWasm()
      .then((wasm) => {
        if (!mountedRef.current) return;
        wasmRef.current = wasm;
        statusRef.current = 'ready';
        bindChoreWasm(wasm);
        setWasmReady(true);
      })
      .catch((error) => {
        if (!mountedRef.current) return;
        statusRef.current = 'fallback';
        setSweReadiness('off');
        console.error('[WaterForceSystem] native init failed; using TypeScript fallbacks', error);
        bindChoreWasm(null);
        updateSWEHeightFieldSnapshot({ enabled: false, texture: null });
        setSWEStatus(false, null);
      });
  }, []);

  // Visual SWE budget follows the live quality preset (LODManager may downgrade
  // it adaptively). Force math below is NOT gated — it is gameplay-affecting.
  const quality = useQualityPreset();
  const budget = useMemo(() => sweBudgetForQuality(quality), [quality]);

  // What the step reads of this render: a new system would start a new field's bookkeeping.
  const liveRef = useRef({ budget, vehicleType });
  useLayoutEffect(() => {
    liveRef.current = { budget, vehicleType };
  }, [budget, vehicleType]);
  useEffect(() => {
    const water = createWaterSimSystem({
      host: hostRef.current,
      getBody: () => {
        const body = vehicleRef.current;
        return body?.applyImpulse ? (body as WaterForceBody) : null;
      },
      getVehicleType: () => liveRef.current.vehicleType,
      getBudget: () => liveRef.current.budget,
      getModule: () => wasmRef.current,
      getWorker: () => {
        const proxy = simProxyRef.current;
        const requests = forceRequestsRef.current;
        return proxy && requests ? { proxy, requests } : null;
      },
    });
    waterRef.current = water;
    const off = runSimCore().register(water);
    return () => {
      off();
      waterRef.current = null;
    };
  }, [vehicleRef]);

  useEffect(() => {
    setWaterForceSystemActive(true);
    setSweReadiness('pending');
    mountedRef.current = true;
    const host = hostRef.current;
    let cancelled = false;

    const decision = resolveSweSimBackendDecision();
    if (decision.backend === 'wasm-worker') {
      // Start the handshake now, so the grid effect below finds the worker
      // READY. Once READY it owns the water forces (Phase B) and the chores.
      getSimWorkerProxy()
        .then((proxy) => {
          if (cancelled || proxy.failed) return;
          simProxyRef.current = proxy;
          forceRequestsRef.current = createSimForceRequests<ForceTarget>(proxy);
          statusRef.current = 'ready';
        })
        .catch(() => {
          if (cancelled) return;
          // Nothing has stepped in the worker: its module never existed, so
          // the main-thread one is still this session's only module.
          demoteSweSimBackendToWasmMain();
          loadMainWasm();
        });
    } else if (decision.backend === 'wasm-main') {
      loadMainWasm();
    } else {
      // Native WebGPU: the WGSL twin steps, forces take the TS math, and the
      // C++ router is absent — the window's edge takes the rest inflow.
      statusRef.current = 'fallback';
      console.info('[WaterForceSystem] native WebGPU: no WASM module this session (TS forces, unrouted edge)');
    }

    return () => {
      cancelled = true;
      mountedRef.current = false;
      bindHeightfieldChoreWorker(null);
      disposeSweHostRouters(host);
      forceRequestsRef.current?.dispose();
      forceRequestsRef.current = null;
      simProxyRef.current = null;
      setWaterForceSystemActive(false);
      setSweReadiness('pending');
      registerVehicleWaterBody(null);
      clearSWEHeightField();
      clearSWEBedSnapshot();
      setSWEStatus(false, null);
    };
  }, [loadMainWasm]);

  // Grid + upload texture are sized by the budget, so a quality change
  // reallocates both. `low` allocates nothing at all. The solver backend was
  // fixed for the session at first use (sweBackend.ts): C++ WASM in the sim
  // worker (or on the main thread), or its WGSL twin on a native-WebGPU boot —
  // never two in one session.
  useEffect(() => {
    setSWEActiveBudget(budget);

    const wasm = wasmRef.current;
    const decision = resolveSweSimBackendDecision();
    const device = decision.backend === 'wgsl' ? getSessionGpuDevice() : null;
    const canStep = device !== null || wasm !== null || decision.backend === 'wasm-worker';
    if (!budget.enabled || !canStep) {
      updateSWEHeightFieldSnapshot({ enabled: false, texture: null, flowTexture: null });
      setSWEStatus(false, null);
      // No budget, or no stepper and none coming (the module failed): settled.
      // No stepper *yet* (the main module is still loading) stays pending.
      if (!budget.enabled || statusRef.current === 'fallback') setSweReadiness('off');
      return;
    }

    let cancelled = false;
    let sim: SweSim | null = null;
    let unsubscribeFatal: (() => void) | null = null;
    // Half floats (#554 B.1): linearly filterable on every WebGL2 GPU, unlike
    // FloatType, and half the upload. sweHost packs the field into these arrays.
    const texture = new THREE.DataTexture(
      new Uint16Array(budget.width * budget.height),
      budget.width,
      budget.height,
      THREE.RedFormat,
      THREE.HalfFloatType,
    );
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    const flowTexture = new THREE.DataTexture(
      new Uint16Array(budget.width * budget.height * SWE_FLOW_CHANNELS),
      budget.width,
      budget.height,
      THREE.RGBAFormat,
      THREE.HalfFloatType,
    );
    flowTexture.minFilter = THREE.LinearFilter;
    flowTexture.magFilter = THREE.LinearFilter;
    flowTexture.wrapS = THREE.ClampToEdgeWrapping;
    flowTexture.wrapT = THREE.ClampToEdgeWrapping;

    // SWE off, as when native init fails: the analytic surface and fallback flow.
    const host = hostRef.current;
    const disableSwe = () => {
      host.grid = null;
      updateSWEHeightFieldSnapshot({ enabled: false, texture: null, flowTexture: null });
      setSWEStatus(false, null);
      setSweReadiness('off');
    };

    const install = (next: SweSim) => {
      sim = next;
      host.grid = next;
      host.texture = texture;
      host.flowTexture = flowTexture;
      resetSweHostForGrid(host);
      setSWEStatus(true, `${budget.width}x${budget.height} ${next.backend}`);
      setSweReadiness('ready');
      console.info(
        `[SWE] backend=${next.backend} (${resolveSweSimBackendDecision().reason}) grid=${budget.width}x${budget.height}`,
      );
    };

    if (device) {
      // The WGSL twin (stepper + swe.wgsl, ~46 kB pre-minify) is native-WebGPU-only, so a
      // WebGL2 boot never fetches it. Its init is already async; the import joins that wait.
      import('./WgslSweSim')
        .then(({ createWgslSweSim }) => createWgslSweSim(device, budget.width, budget.height, budget.cellSize))
        .then((next) => {
          if (cancelled) {
            next.dispose();
            return;
          }
          install(next);
        })
        .catch((error) => {
          if (cancelled) return;
          // Nothing has stepped yet, so falling back keeps "one backend per
          // session" — the WGSL field never existed.
          console.error('[WaterForceSystem] WGSL SWE init failed; using the WASM stepper', error);
          demoteSweSimBackendToWasm();
          // The module loads only now; `wasmReady` re-runs this effect on wasm-main.
          const fallbackWasm = wasmRef.current;
          if (fallbackWasm) install(createWasmSweSim(fallbackWasm, budget.width, budget.height, budget.cellSize));
          else loadMainWasm();
        });
    } else if (decision.backend === 'wasm-worker') {
      getSimWorkerProxy()
        .then((proxy) => {
          if (cancelled) return;
          if (proxy.failed) {
            // The worker died after an earlier grid had stepped in it; a fresh
            // main-thread field would be a second backend this session.
            disableSwe();
            return;
          }
          const next = createWorkerSweSim(proxy, budget.width, budget.height, budget.cellSize);
          unsubscribeFatal = proxy.onFatal(() => {
            bindHeightfieldChoreWorker(null);
            if (host.grid === next) disableSwe();
          });
          // The debug-stat chores run on the worker's module, over its field.
          bindHeightfieldChoreWorker((thumbWidth, thumbHeight) =>
            proxy.requestChores(next.gridId, thumbWidth, thumbHeight));
          install(next);
        })
        .catch((error) => {
          if (cancelled) return;
          // Nothing has stepped in the worker, so the main-thread stepper is
          // still this session's only backend.
          console.warn('[WaterForceSystem] sim worker unavailable; stepping SWE on the main thread', error);
          demoteSweSimBackendToWasmMain();
          // The mount effect loads the main module; `wasmReady` re-runs this effect.
          const fallbackWasm = wasmRef.current;
          if (fallbackWasm) install(createWasmSweSim(fallbackWasm, budget.width, budget.height, budget.cellSize));
        });
    } else if (wasm) {
      install(createWasmSweSim(wasm, budget.width, budget.height, budget.cellSize));
    }

    return () => {
      cancelled = true;
      unsubscribeFatal?.();
      bindHeightfieldChoreWorker(null);
      sim?.dispose();
      host.grid = null;
      texture.dispose();
      flowTexture.dispose();
      host.texture = null;
      host.flowTexture = null;
      host.bed.valid = false;
      clearSWEBedSnapshot();
      updateSWEHeightFieldSnapshot({ enabled: false, texture: null, flowTexture: null });
      setSWEStatus(false, null);
    };
  }, [budget, wasmReady, loadMainWasm]);

  useFrame(() => {
    presentSweHost(hostRef.current, budget);
    // The debug overlay's readout: a fresh object each frame, so only on a
    // debug / harness page (#521 D).
    const last = waterRef.current?.last;
    if (!debugGlobals || !last) return;
    const { flow } = last;
    setDebugTap('waterForce', {
      status: statusRef.current,
      origin: { x: last.originX, z: last.originZ },
      sampleCount: last.bodies,
      sweBudget: budget,
      forcesIn: last.owner,
      forcesInFlight: last.owner === 'sim-worker' ? (forceRequestsRef.current?.inFlight ?? 0) : 0,
      sampledDir: [flow.dirX, flow.dirZ],
      sampledSpeed: flow.speed,
      stage: flow.surfaceOffset,
      stagedWaterLevel: stagedWaterLevel(WATER_LEVEL, flow),
      fallbackDir: [FALLBACK_FLOW_DIR.x, FALLBACK_FLOW_DIR.z],
      source: flow.source,
      wet: flow.wet,
    });
  }, WATER_FRAME_PRIORITY);

  return null;
}

export default WaterForceSystem;
