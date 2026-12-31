/**
 * benchmark.tsx — `?bench=1`, from boot to report (#683 A). A chunk of its own, never precached.
 *
 * The page exists for this: it starts by itself, saves nothing it does (its runs are not the
 * player's), and leaves by reloading without the flag. `?bench=quick` walks the same cells in a
 * few frames each, for the smoke.
 */
import { createRoot } from 'react-dom/client';
import { BUILD_IDENTITY } from '../buildIdentity';
import { editQuery, queryParam } from '../config/queryFlags';
import { getRendererDiagnostics } from '../rendering/rendererState';
import { getSceneRenderer } from '../rendering/sceneRendererSlot';
import { flushStore, holdStoreWrites } from '../systems/persistence/store';
import { useSessionStore } from '../systems/session/sessionStore';
import { useSettingsStore } from '../systems/settings/useSettingsStore';
import { DEFAULT_MAP_CONFIG } from '../systems/map/MapSystem';
import { setProceduralSeedOverride, setVehicleOverride } from '../utils/runContext';
import { BenchPanel, type BenchActions } from './BenchPanel';
import { describeAdapter } from './adapter';
import { BENCH_POSES, BENCH_PRESETS, BENCH_TIMING, BENCH_TIMING_QUICK, BENCH_VERSION } from './benchPlan';
import { runBenchmark } from './benchRun';
import { createBenchStage, type BenchPageControls } from './benchStage';
import { recommendPreset } from './benchStats';
import { useBenchStore } from './benchStore';

export { setBenchVehicle } from './benchStage';

/** Leave the page as it was found: the runs rewrote `?map=`. */
function reloadPage(map: string | null, again: boolean): void {
  editQuery((params) => {
    if (map === null) params.delete('map');
    else params.set('map', map);
    if (!again) params.delete('bench');
  });
  window.location.reload();
}

function openPanel(actions: BenchActions): void {
  const host = document.createElement('div');
  document.body.appendChild(host);
  createRoot(host).render(<BenchPanel actions={actions} />);
  // The game under the panel still listens: Enter would start a run, Escape pause this one.
  window.addEventListener(
    'keydown',
    (e) => {
      e.stopPropagation();
      if (e.code === 'Escape') actions.leave();
    },
    { capture: true },
  );
}

export async function startBenchmark(page: BenchPageControls): Promise<void> {
  holdStoreWrites(true);
  const map = queryParam('map');
  const quick = queryParam('bench') === 'quick';
  openPanel({
    acceptPreset: (quality) => {
      // The one thing this page saves.
      holdStoreWrites(false);
      useSettingsStore.getState().setQuality(quality);
      holdStoreWrites(true);
      void flushStore();
    },
    again: () => void flushStore().then(() => reloadPage(map, true)),
    leave: () => void flushStore().then(() => reloadPage(map, false)),
  });

  setVehicleOverride('runner');
  setProceduralSeedOverride(DEFAULT_MAP_CONFIG.seed);
  useSessionStore.getState().setGhostEnabled(false);
  const timing = quick ? BENCH_TIMING_QUICK : BENCH_TIMING;
  try {
    const cells = await runBenchmark(createBenchStage(page, timing), BENCH_POSES, BENCH_PRESETS, timing, (step) =>
      useBenchStore.setState({ step }),
    );
    const { activeBackend } = getRendererDiagnostics();
    const report = {
      version: BENCH_VERSION,
      build: BUILD_IDENTITY,
      backend: activeBackend === 'webgpu' ? 'WebGPU' : 'WebGL2',
      adapter: describeAdapter(getSceneRenderer()),
      gpuTimed: cells.some((c) => c.gpu !== null),
      quick,
      cells,
      recommendation: recommendPreset(cells),
    };
    page.quit();
    useBenchStore.setState({ phase: 'done', report });
  } catch (error) {
    console.error('[bench]', error);
    page.quit();
    useBenchStore.setState({ phase: 'error' });
  }
}
