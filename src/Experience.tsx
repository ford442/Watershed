import { KeyboardControls } from '@react-three/drei';
import { Suspense, useEffect } from 'react';
import { BiomeProvider, BiomeTransition } from './systems/biome/BiomeSystem';
import { LODProvider, PerformanceMonitor } from './systems/lod/LODManager';
import { SunPositionProvider } from './systems/lighting/SunPositionSystem';
import FrameWorkTimer from './rendering/FrameWorkTimer';
import RendererDiagnosticsMonitor from './rendering/RendererDiagnosticsMonitor';
import BootAssetPreloader from './components/BootAssetPreloader';
import InnerExperience from './experience/InnerExperience';
import { ShaderWarmup } from './experience/ShaderWarmup';
import { lazyComponent } from './utils/lazyComponent';
import { NOOP_DEBUG } from './experience/constants';
import { initShelfLaunchScoringListener } from './systems/score/LaunchScoringSession';
import { initLaunchRewardListener } from './systems/score/launchRewards';
import { initSplitRecordingListener } from './systems/ghost/SplitRecorder';
import { initRunFinishListener } from './systems/ghost/runFinish';
import { initStoneTallyListener } from './systems/journey/finishStones';
import { initHistoryTally } from './systems/history/historyBoot';
import { loadRivalGhostFromUrl } from './systems/ghost/rivalGhostUrl';
import { getActiveMapId } from './utils/runContext';
import { useSettingsStore } from './systems/settings/useSettingsStore';
import { bindingsToDreiMap } from './systems/settings/settingsDerive';
import type { RendererPreference } from './rendering/types';
import type { ExperienceProps, InnerExperienceProps } from './experience/types';
import { queryFlags } from './config/queryFlags';
import type { VehicleKind } from './vehicles/vehicleKind';

// `?debug=1` only: stats.js stays out of the boot path.
const DebugStats = lazyComponent(() => import('./harness/DebugStats')).Component;
// The DebugPanel's renderer / heap sampler: `?debug=1` only, so not in the entry.
const PerfCheckpointMonitor = lazyComponent(() => import('./debug/PerfCheckpointMonitor')).Component;

export type { ExperienceProps, InnerExperienceProps, VehicleKind, RendererPreference };

/**
 * Experience — provider shell documented in SYSTEMS.md.
 *
 * Nests LOD → Biome → SunPosition, then mounts InnerExperience for scene graph wiring.
 */
export default function Experience({
  debug = NOOP_DEBUG,
  physicsDebug = false,
  rendererPreference = 'webgl',
  wireframeDebug = false,
  cleanTest = false,
  worldEnabled = true,
  mapId,
  onMapChange,
  onReturnToMenu,
  onRestartRun,
  onNewExpedition,
  launchHour,
}: ExperienceProps) {
  const isDebug = queryFlags().debug;

  // Rebindable controls: derive drei's KeyboardControls map from the settings
  // store. Changing the reference rebuilds drei's listeners (a brief reset of
  // pressed keys is expected and fine — rebinding happens paused/unlocked).
  const bindings = useSettingsStore((s) => s.bindings);
  const keyboardMap = bindingsToDreiMap(bindings);

  useEffect(() => {
    initShelfLaunchScoringListener();
    initLaunchRewardListener();
    initSplitRecordingListener();
    initRunFinishListener();
    initStoneTallyListener();
    initHistoryTally();
    void loadRivalGhostFromUrl(getActiveMapId(mapId ?? null));
  }, [mapId]);

  return (
    <>
      {isDebug && (
        <Suspense fallback={null}>
          <DebugStats />
        </Suspense>
      )}
      <BootAssetPreloader />
      {/* Always on: the render-scale valve runs on frame work, not rAF time (#466). */}
      <FrameWorkTimer />
      <KeyboardControls map={keyboardMap}>
        <LODProvider initialQuality="high" enableAdaptive targetFPS={60}>
          {/* timeOfDay follows the run's sky clock (launch hour + sim time). */}
          <BiomeProvider initialBiome="canyonSummer" enableTimeOfDay>
            <SunPositionProvider>
              <BiomeTransition />
              <InnerExperience
                debug={debug}
                physicsDebug={physicsDebug}
                wireframeDebug={wireframeDebug}
                cleanTest={cleanTest}
                worldEnabled={worldEnabled}
                mapId={mapId}
                onMapChange={onMapChange}
                onReturnToMenu={onReturnToMenu}
                onRestartRun={onRestartRun}
                onNewExpedition={onNewExpedition}
                launchHour={launchHour}
              />
              {/* Compiles the run's first-second programs while the menu is up (#466 audit B). */}
              <ShaderWarmup worldEnabled={worldEnabled} />
              <PerformanceMonitor visible={import.meta.env.DEV} />
              <RendererDiagnosticsMonitor preference={rendererPreference} />
              {debug.debugEnabled && (
                <Suspense fallback={null}>
                  <PerfCheckpointMonitor />
                </Suspense>
              )}
            </SunPositionProvider>
          </BiomeProvider>
        </LODProvider>
      </KeyboardControls>
    </>
  );
}
