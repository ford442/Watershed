/**
 * sweParity — WGSL twin vs the C++ stepper, scenario by scenario (#435).
 *
 * Runs the committed watershed_native.wasm and swe.wgsl side by side on the
 * same fixtures and requires them to agree within 1e-5 — the tolerance
 * smoke_test.mjs holds the WASM export to against its TS twin. Also compares
 * the `sampleSWEFlow` hull samples Rapier reads, and checks the #397
 * hydroContrast margins on both backends.
 *
 * Needs a real WebGPU device, so it runs in a browser:
 * `pnpm test:wgsl` (verification/swe_wgsl_parity.mjs) serves
 * verification/swe_wgsl_parity.html and drives it in headless Chromium.
 * Never imported by the game.
 */
import type { WatershedNativeModule } from './wasmAbi';
import { createParityKit, type SweParityResult } from './sweParityKit';
import { runCoreScenarios } from './sweParityCore';
import { runScrollScenarios } from './sweParityScroll';
import { runHydroScenarios } from './sweParityHydro';

export { SWE_PARITY_TOLERANCE, type SweParityResult } from './sweParityKit';

export async function runSweParitySuite(
  wasm: WatershedNativeModule,
  device: GPUDevice,
): Promise<SweParityResult[]> {
  const kit = createParityKit(wasm, device);
  await runCoreScenarios(kit);
  await runScrollScenarios(kit);
  await runHydroScenarios(kit);
  return kit.results;
}
