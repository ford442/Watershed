/**
 * SWEHeightField — shared shallow-water height field for visual deformation.
 *
 * WaterForceSystem owns the WASM grid and uploads a DataTexture each frame.
 * SplashSystem and other gameplay events enqueue disturbances via injectSWEDisturbance.
 *
 * The grid is quality-budgeted (see sweQuality.ts): on the `low` preset the whole
 * path is off, and `setSWEActiveBudget` makes disturbance injection a no-op so
 * splash events don't grow an unbounded queue nobody drains.
 */

import * as THREE from 'three';
import { sweBudgetForQuality, type SWEBudget } from './sweQuality';
import { defineRunState } from '../../sim/core/runScope';

// Defined in the pure sweQuality.ts so the sim worker can read it without THREE.
export { SWE_MEAN_DEPTH } from './sweQuality';

/** Baseline (high-preset) grid — kept as the historical default for consumers. */
export const SWE_GRID_WIDTH = 48;
export const SWE_GRID_HEIGHT = 32;
export const SWE_CELL_SIZE = 0.5;

/** Cap on queued disturbances, so a stalled consumer can't grow the queue forever. */
const MAX_PENDING_DISTURBANCES = 64;

export interface SWEDisturbance {
  worldX: number;
  worldZ: number;
  radius: number;
  amplitude: number;
}

export interface SWEHeightFieldSnapshot {
  texture: THREE.DataTexture | null;
  /**
   * RGBA float (u, w, depth, div) on the same grid, same `fieldVersion` as `texture`
   * (see sweSurfaceField.ts). The water surface reads streak direction and foam from it.
   */
  flowTexture: THREE.DataTexture | null;
  originX: number;
  originZ: number;
  cellSize: number;
  width: number;
  height: number;
  enabled: boolean;
  /** Vertex displacement scale for the water shader (quality-budgeted). */
  displacementScale: number;
  /**
   * Bumped once per uploaded SWE frame (`fieldVersion`): the visual water
   * field steps once per new value, so it is a function of the frames.
   */
  version: number;
  /** Seconds one SWE step integrates at this budget (the field's dt). */
  stepInterval: number;
}

const fieldState = defineRunState('swe-height-field', () => ({
  pendingDisturbances: [] as SWEDisturbance[],
  activeBudget: sweBudgetForQuality('high') as SWEBudget,
  snapshot: emptySnapshot(sweBudgetForQuality('high')) as SWEHeightFieldSnapshot,
}));

/** The budget WaterForceSystem is currently running. */

const emptySnapshot = (activeBudget: SWEBudget): SWEHeightFieldSnapshot => ({
  texture: null,
  flowTexture: null,
  originX: 0,
  originZ: 0,
  cellSize: activeBudget.cellSize || SWE_CELL_SIZE,
  width: activeBudget.width || SWE_GRID_WIDTH,
  height: activeBudget.height || SWE_GRID_HEIGHT,
  enabled: false,
  displacementScale: activeBudget.displacementScale,
  version: 0,
  stepInterval: activeBudget.enabled && activeBudget.stepHz > 0 ? 1 / activeBudget.stepHz : 0,
});


/**
 * Publish the budget WaterForceSystem is running. When the budget is disabled,
 * queued disturbances are dropped and new ones are ignored.
 */
export function setSWEActiveBudget(budget: SWEBudget): void {
  const field = fieldState();
  field.activeBudget = budget;
  if (!budget.enabled) {
    field.pendingDisturbances.length = 0;
  }
}

/** Queue a Gaussian bump at world XZ (consumed on the next SWE step). */
export function injectSWEDisturbance(
  worldX: number,
  worldZ: number,
  radius = 1.5,
  amplitude = 0.35,
): void {
  const field = fieldState();
  if (!field.activeBudget.enabled) return;
  // Finite at the door (#533): a NaN amplitude became a NaN η cell.
  if (!Number.isFinite(worldX) || !Number.isFinite(worldZ) || !Number.isFinite(radius) || !Number.isFinite(amplitude)) return;
  if (field.pendingDisturbances.length >= MAX_PENDING_DISTURBANCES) return;
  field.pendingDisturbances.push({ worldX, worldZ, radius, amplitude });
}

/** Drain and return queued disturbances for the current frame. */
export function consumeSWEDisturbances(): SWEDisturbance[] {
  const field = fieldState();
  if (field.pendingDisturbances.length === 0) return [];
  const batch = field.pendingDisturbances.splice(0, field.pendingDisturbances.length);
  return batch;
}

export function getSWEHeightFieldSnapshot(): SWEHeightFieldSnapshot {
  const field = fieldState();
  return field.snapshot;
}

export function updateSWEHeightFieldSnapshot(next: Partial<SWEHeightFieldSnapshot>): void {
  const field = fieldState();
  field.snapshot = { ...field.snapshot, ...next };
}

export function clearSWEHeightField(): void {
  const field = fieldState();
  if (field.snapshot.texture) {
    field.snapshot.texture.dispose();
  }
  if (field.snapshot.flowTexture) {
    field.snapshot.flowTexture.dispose();
  }
  field.snapshot = emptySnapshot(field.activeBudget);
  field.pendingDisturbances.length = 0;
}
