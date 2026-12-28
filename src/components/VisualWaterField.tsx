/**
 * VisualWaterField — steps the visual water field and publishes it (#595 C).
 *
 * Once per SWE frame that reaches the renderer (the snapshot's `version`), the
 * field takes one step forced by that frame's `sweFlowMap`, with the SWE's step
 * interval as dt, in a window that follows the camera (`advanceWaterFieldWindow`).
 * The water material samples what this publishes (`waterFieldSnapshot.ts`).
 *
 * Every frame it also throws wall spray / mist candidates over the window
 * (`createFieldSprayGpu`, B.3): the particle kernel keeps a candidate only
 * where the field's spray channel (|∇·v|) ramps past SPRAY_GATE_LO.
 *
 * The budget (`waterFieldBudget`) is off on Low, 256² on Medium and on the
 * WebGL2 backend (fragment ping-pong), 512² on High / Ultra with native WebGPU
 * compute; `?waterField=0` turns it off. Render-only: it reads the SWE
 * snapshot and the camera, and nothing it writes reaches the sim.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { queryFlags } from '../config/queryFlags';
import { useKeyedResources } from '../hooks/useKeyedResources';
import { getLoadedNodeMaterials } from '../materials/nodeMaterials';
import { isComputeCapableRenderer } from '../rendering/compute/particleComputeGate';
import {
  WATER_FIELD,
  WATER_FIELD_OFF,
  advanceWaterFieldWindow,
  fieldSprayCapacity,
  fieldSprayRate,
  meanSweFlow,
  waterFieldBudget,
  type WaterFieldBudget,
} from '../rendering/compute/waterFieldCore';
import {
  getWaterFieldSnapshot,
  publishWaterFieldSnapshot,
  waterFieldImpulseQueue,
} from '../rendering/compute/waterFieldSnapshot';
import type { WaterFieldRenderer } from '../rendering/compute/waterField';
import { useParticleGpu } from '../rendering/compute/useParticleGpu';
import { detectActiveBackend } from '../rendering/rendererState';
import { WATER_SURFACE_LAYER } from '../rendering/renderLayers';
import { createRng } from '../math/random';
import { useQualityPreset } from '../systems/session/sessionStore';
import { getSWEHeightFieldSnapshot } from '../systems/water/SWEHeightField';
import { getVehicleWaterLevel } from '../systems/water/vehicleWaterDatum';
import type { SweWindow } from '../systems/water/sweScroll';

const _eye = new THREE.Vector3();
const _look = new THREE.Vector3();

/** This module's visual stream: spray seeds. */
const random = createRng(0x5b7a3e11);
/** dt above this is a stall, not motion. */
const MAX_SPRAY_DT = 0.1;

/** The field budget for renderer `gl` at `quality` (off without the node renderer or with `?waterField=0`). */
export function resolveWaterFieldBudget(gl: unknown, quality: Parameters<typeof waterFieldBudget>[0]): WaterFieldBudget {
  if (!queryFlags().waterField || !isComputeCapableRenderer(gl)) return WATER_FIELD_OFF;
  return waterFieldBudget(quality, detectActiveBackend(gl as Parameters<typeof detectActiveBackend>[0]) === 'webgpu');
}

export default function VisualWaterField() {
  const gl = useThree((state) => state.gl);
  const quality = useQualityPreset();
  const budget = useMemo(() => resolveWaterFieldBudget(gl, quality), [gl, quality]);

  // One field per grid and driver, kept (#668 B): presets that share a budget
  // share the field, and Low only stops stepping it.
  const modules = getLoadedNodeMaterials();
  const fieldKey = budget.enabled && modules ? `${budget.size}:${budget.driver}` : null;
  const createField = useCallback(
    () => modules!.waterField.createWaterField(budget.size, budget.driver),
    [modules, budget],
  );
  const field = useKeyedResources(gl, fieldKey, createField);

  // Wall spray and mist (B.3): only with the field, and only on the compute path.
  const gpu = useParticleGpu();
  const createSpray = useCallback(() => {
    const created = gpu!.recipes.createFieldSprayGpu(fieldSprayCapacity(budget));
    // On the water layer: the planar reflection's camera leaves it out (spray a
    // few cm over the water is not worth a draw in the mirror); the main camera
    // enables it with the water surface.
    created.mesh.layers.set(WATER_SURFACE_LAYER);
    return created;
  }, [gpu, budget]);
  const spray = useKeyedResources(gpu, fieldKey && gpu ? String(fieldSprayCapacity(budget)) : null, createSpray);
  // As the field: kept, but its droplets are not left frozen mid-air from before the preset change.
  useEffect(() => {
    spray?.reset();
  }, [spray]);

  const stateRef = useRef<{
    window: SweWindow | null;
    version: number;
    step: number;
    flowX: number;
    flowZ: number;
    sprayCarry: number;
    clear: boolean;
  }>({ window: null, version: -1, step: 0, flowX: 0, flowZ: 0, sprayCarry: 0, clear: true });

  useEffect(() => {
    // `clear`: a kept field comes back with old water in it.
    stateRef.current = { window: null, version: -1, step: 0, flowX: 0, flowZ: 0, sprayCarry: 0, clear: true };
    return () => publishWaterFieldSnapshot(null);
  }, [field]);

  useFrame(({ camera }, delta) => {
    if (!field) return;
    camera.getWorldPosition(_eye);
    stepField(camera);
    if (spray && gpu) stepSpray(gpu.renderer, delta);
  });

  /** The spray candidates of this frame over the window, gated on the field just published. */
  const stepSpray = (renderer: Parameters<NonNullable<typeof spray>['step']>[0], delta: number) => {
    if (!spray) return;
    const state = stateRef.current;
    const snapshot = getWaterFieldSnapshot();
    const dt = Math.min(MAX_SPRAY_DT, Math.max(0, delta));
    if (!snapshot.enabled || !snapshot.texture) {
      state.sprayCarry = 0;
      spray.step(renderer, dt, null);
      return;
    }
    state.sprayCarry += fieldSprayRate(budget) * dt;
    const count = Math.floor(state.sprayCarry);
    state.sprayCarry -= count;
    const half = snapshot.size * snapshot.cellSize * 0.5;
    spray.emit(
      {
        x: snapshot.originX + half - snapshot.cellSize * 0.5,
        z: snapshot.originZ + half - snapshot.cellSize * 0.5,
        waterY: getVehicleWaterLevel() ?? _eye.y - 1.5,
        halfX: half * WATER_FIELD.SPRAY_AREA,
        halfZ: half * WATER_FIELD.SPRAY_AREA,
        flowX: state.flowX,
        flowZ: state.flowZ,
      },
      count,
      random(),
    );
    spray.step(renderer, dt, {
      texture: snapshot.texture,
      originX: snapshot.originX,
      originZ: snapshot.originZ,
      cellSize: snapshot.cellSize,
      size: snapshot.size,
      lo: WATER_FIELD.SPRAY_GATE_LO,
      hi: WATER_FIELD.SPRAY_GATE_HI,
    });
  };

  /** One field step per SWE frame that reached the renderer. */
  const stepField = (camera: THREE.Camera) => {
    if (!field) return;
    const swe = getSWEHeightFieldSnapshot();
    const state = stateRef.current;
    if (swe.version === state.version) return;
    state.version = swe.version;
    if (!swe.enabled || !swe.flowTexture || !(swe.stepInterval > 0)) return;

    camera.getWorldDirection(_look);
    const advance = advanceWaterFieldWindow(state.window, _eye.x, _eye.z, _look.x, _look.z, budget);
    if (!advance) return;

    const flowBits = swe.flowTexture.image.data as Uint16Array;
    const mean = meanSweFlow(flowBits, swe.width * swe.height);
    state.flowX = mean.x;
    state.flowZ = mean.z;
    const queue = waterFieldImpulseQueue();
    const impulseCount = queue.pack();
    field.step(
      gl as unknown as WaterFieldRenderer,
      {
        size: budget.size,
        cellSize: budget.cellSize,
        originCellX: advance.window.cellX,
        originCellZ: advance.window.cellZ,
        // A shift past the grid reads history from outside it, which is zero.
        shiftX: state.clear ? 2 * budget.size : advance.shiftX,
        shiftZ: state.clear ? 2 * budget.size : advance.shiftZ,
        dt: swe.stepInterval,
        step: state.step,
        swe: {
          width: swe.width,
          height: swe.height,
          originX: swe.originX,
          originZ: swe.originZ,
          cellSize: swe.cellSize,
        },
        flowX: mean.x,
        flowZ: mean.z,
        impulses: queue.packed,
        impulseCount,
      },
      swe.flowTexture,
    );
    state.window = advance.window;
    state.clear = false;
    state.step = (state.step + 1) >>> 0;
    publishWaterFieldSnapshot({
      texture: field.texture,
      originX: advance.window.originX,
      originZ: advance.window.originZ,
      cellSize: budget.cellSize,
      size: budget.size,
      enabled: true,
    });
  };

  return spray ? <primitive object={spray.mesh} /> : null;
}
