/**
 * sweHostField — the field-side helpers of the SWE host (sweHost.ts split):
 * player disturbances into the grid, the half-float texture upload, and the
 * canyon-floor bed re-rasterization.
 */

import * as THREE from 'three';
import type { SweSim } from './sweSim';
import { packHalfFloats } from './halfFloatPack';
import {
  SWE_MEAN_DEPTH,
  consumeSWEDisturbances,
  getSWEHeightFieldSnapshot,
  updateSWEHeightFieldSnapshot,
} from './SWEHeightField';
import { sweStepInterval, type SWEBudget } from './sweQuality';
import {
  getBathymetryRevision,
  getRegisteredBathymetryCount,
  sampleBathymetryInto,
} from './bathymetrySampler';
import { publishSWEBedSnapshot } from './sweBedDebug';
import { getSweObstacleRevision, stampSweObstacles } from './sweObstacles';

function worldToGridIndex(
  worldX: number,
  worldZ: number,
  originX: number,
  originZ: number,
  budget: SWEBudget,
): { gx: number; gz: number } | null {
  const gx = Math.round((worldX - originX) / budget.cellSize);
  const gz = Math.round((worldZ - originZ) / budget.cellSize);
  if (gx < 0 || gx >= budget.width || gz < 0 || gz >= budget.height) return null;
  return { gx, gz };
}

export function applyDisturbances(
  grid: SweSim,
  originX: number,
  originZ: number,
  disturbances: ReturnType<typeof consumeSWEDisturbances>,
  budget: SWEBudget,
  /** Told of every cell raised (the river voice, on a league run). */
  heard?: (index: number, amount: number) => void,
): void {
  for (const d of disturbances) {
    const center = worldToGridIndex(d.worldX, d.worldZ, originX, originZ, budget);
    if (!center) continue;

    const radiusCells = Math.max(1, Math.ceil(d.radius / budget.cellSize));
    for (let dz = -radiusCells; dz <= radiusCells; dz += 1) {
      for (let dx = -radiusCells; dx <= radiusCells; dx += 1) {
        const gx = center.gx + dx;
        const gz = center.gz + dz;
        if (gx < 0 || gx >= grid.width || gz < 0 || gz >= grid.height) continue;
        const dist = Math.hypot(dx, dz) * budget.cellSize;
        if (dist > d.radius) continue;
        const falloff = Math.exp(-(dist * dist) / Math.max(d.radius * d.radius, 0.01));
        const idx = gz * grid.width + gx;
        grid.addSurface(idx, d.amplitude * falloff);
        heard?.(idx, d.amplitude * falloff);
      }
    }
  }
}

/**
 * Pack the field into the two half-float DataTextures and flag them for upload
 * (#533, #554 B.1). The sources are the sim's `h` (the heap view on wasm-main,
 * the mirror on wasm-worker / wgsl) and the RGBA plane `packSurface` returns —
 * packed by one native call here on wasm-main, by the worker (or the GPU)
 * before the frame crossed. Each texture owns one Uint16Array, allocated with
 * it; this is one table-driven pass per value (packHalfFloats, ~0.1 ms for a
 * 128 × 80 window) and allocates nothing. Half floats are what makes the
 * textures linearly filterable on every WebGL2 GPU (RGBA32F needs
 * OES_texture_float_linear, which most mobile GPUs lack), so the surface
 * samples η and flow smoothly instead of in cell-sized steps.
 */
export function uploadHeightTexture(
  grid: SweSim,
  texture: THREE.DataTexture,
  flowTexture: THREE.DataTexture,
  originX: number,
  originZ: number,
  budget: SWEBudget,
): void {
  packHalfFloats(grid.h, texture.image.data as Uint16Array);
  texture.needsUpdate = true;
  // Same fieldVersion, same origin: (u, w, depth, div) for the field `h` holds.
  packHalfFloats(grid.packSurface(SWE_MEAN_DEPTH), flowTexture.image.data as Uint16Array);
  flowTexture.needsUpdate = true;
  updateSWEHeightFieldSnapshot({
    texture,
    flowTexture,
    originX,
    originZ,
    cellSize: budget.cellSize,
    width: budget.width,
    height: budget.height,
    displacementScale: budget.displacementScale,
    enabled: true,
    version: getSWEHeightFieldSnapshot().version + 1,
    stepInterval: sweStepInterval(budget),
  });
}

export interface BedState {
  valid: boolean;
  revision: number;
  originX: number;
  originZ: number;
}

/**
 * Re-rasterize the canyon floor into `grid.b` when the sampling window has
 * moved a whole cell or the treadmill has swapped segments. Every cell is
 * rewritten, so a recycled slot cannot leak its predecessor's bed. The frame
 * scrolls the field first, so this overwrites a bed that is already in the new
 * index frame, with the world-correct floor.
 */
export function refreshBed(
  grid: SweSim,
  originX: number,
  originZ: number,
  budget: SWEBudget,
  state: BedState,
): void {
  // Segments swapped, or the things standing in them (sweObstacles.ts).
  const revision = getBathymetryRevision() + getSweObstacleRevision();
  // The window only ever moves by whole cells (advanceSweWindow), so half a cell
  // is a threshold no rounding can miss — a scroll always re-rasterizes.
  const moved =
    Math.abs(originX - state.originX) >= budget.cellSize * 0.5 ||
    Math.abs(originZ - state.originZ) >= budget.cellSize * 0.5;
  if (state.valid && revision === state.revision && !moved) return;

  const covered = sampleBathymetryInto(
    grid.b,
    originX,
    originZ,
    budget.cellSize,
    grid.width,
    grid.height,
  );
  stampSweObstacles(grid.b, originX, originZ, budget.cellSize, grid.width, grid.height);
  const repaired = grid.commitBed();

  state.valid = true;
  state.revision = revision;
  state.originX = originX;
  state.originZ = originZ;

  publishSWEBedSnapshot({
    bed: grid.b,
    width: grid.width,
    height: grid.height,
    cellSize: budget.cellSize,
    originX,
    originZ,
    coveredCells: covered,
    repairedCells: repaired,
    sourceCount: getRegisteredBathymetryCount(),
  });
}

