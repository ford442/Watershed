import { lazy, Suspense } from 'react';
import { PointerLockControls } from '@react-three/drei';
import EnhancedSky from '../components/EnhancedSky';
import FlowForecast from '../components/FlowForecast';
import { PostProcessingPipeline } from '../components/PostProcessingPipeline';
import { CameraShake } from '../hooks/useCameraShake';
import TrackManager from '../components/TrackManager';
import SpeedWindAudio from '../components/SpeedWindAudio';
import RiverVoiceAudio from '../components/RiverVoiceAudio';
import { useLOD } from '../systems/lod/LODManager';
import { PhysicsStage } from '../physics/PhysicsStage';
import { DAM_RELEASE_SCHEDULE, NOOP_DEBUG } from './constants';
import ExperienceUI from './ExperienceUI';
import HeadlessSkySphere from './HeadlessSkySphere';
import SceneLighting from './SceneLighting';
import { useSetPiece } from '../hooks/useSetPiece';
import VehicleMount from './VehicleMount';
import LevelFragments from '../components/LevelFragments';
import PillarDustVFX from '../components/Obstacles/PillarDustVFX';
import WindLeaves from '../components/Environment/WindLeaves';
import SurvivalMarkers from '../components/Survival/SurvivalMarkers';
import { useSettingsStore } from '../systems/settings/useSettingsStore';
import GhostReplayer from '../components/GhostReplayer';
import { VisualWaterFieldLayer, WaterReflectionLayer, WaterPhysicsEffects } from './WaterStack';
import SettingsLookSync from '../ui/SettingsLookSync';
import { isCleanTestMode } from '../utils/cleanTestMode';
import { useInnerExperience } from './hooks/useInnerExperience';
import WeatherSystem from '../components/WeatherSystem';
import { getActiveConditions } from '../systems/journey/runSession';
import { weatherScriptHasWeather } from '../systems/weather/weatherScript';
import { WeatherDirectorTick } from '../systems/weather/WeatherDirectorTick';
import { SkyClockTick } from '../systems/sky/SkyClockTick';
import { SimCoreTick } from './SimCoreTick';
import type { InnerExperienceProps } from './types';
import { InputHubTick } from '../input/InputHubTick';
import { isTouchInputMode } from '../input/touchMode';
import { isScriptedRunLive } from '../input/scriptedRun';
import { clockedRunOwner, isRaceRun } from '../input/fixedClock';
import { runStageFor } from './runClock/runStages';
import { useHazardsUp } from '../hooks/useHazardsUp';
import { getExpeditionView } from '../systems/expedition/expeditionRun';
import { usePhotoOpen } from '../systems/photo/photoOpen';

// #485 C: step-time instrumentation for the DebugPanel and `pnpm profile:physics`
// (which runs with ?cleanTest=1, never ?debug=1) — not part of play, so not in the entry.
const PhysicsPerfMonitor = lazy(() => import('../debug/PhysicsPerfMonitor'));

// Map sources behind a URL flag: `?level=` (LevelLoader — a player's river from the StartMenu
// takes the same path) and `?reach=` (ReachManager + the Reach
// streamer, reactive audio and manifest normalizer). The campaign default mounts neither, so
// their code loads only for the session that asks. Suspense stays local: the vehicle, water and
// HUD keep running while the chunk lands.
const LevelLoader = lazy(() => import('./LevelLoader'));
const ReachManager = lazy(() => import('./ReachManager'));
// The centreline guide assist (#558 D.1): its own chunk, fetched only when on.
const GuideRibbon = lazy(() => import('../components/GuideRibbon'));
// A hazard's in-world telegraph (#578 A): its own chunk, fetched only while a hazard is up.
const HazardTelegraph = lazy(() => import('../components/Hazards/HazardTelegraph'));
// Photo mode's free camera and capture (E.1): its own chunk, mounted only while Photo mode is open.
const PhotoStage = lazy(() => import('../components/PhotoStage'));

// The fork's gates, and what the page keeps of an expedition (#684): its own chunk, for that mode only.
const ExpeditionStage = lazy(() => import('./expedition/ExpeditionStage'));

/**
 * InnerExperience — game scene composition (providers are mounted in Experience.tsx).
 */
export default function InnerExperience({
  debug = NOOP_DEBUG,
  physicsDebug = false,
  wireframeDebug = false,
  cleanTest = false,
  worldEnabled = true,
  mapId,
  onMapChange,
  onReturnToMenu,
  onRestartRun,
  onNewExpedition,
  launchHour,
}: InnerExperienceProps) {
  const state = useInnerExperience({
    debug,
    physicsDebug,
    cleanTest,
    mapId,
    onMapChange,
    onReturnToMenu,
    launchHour,
  });
  const { config: lodConfig, quality: lodQuality } = useLOD();
  const guideRibbon = useSettingsStore((s) => s.guideRibbon && s._hasHydrated);
  const hazardsUp = useHazardsUp();
  const photoOpen = usePhotoOpen();

  // The day's conditions are fixed at launch with the hour; the director steps the weather script.
  const conditions = getActiveConditions();
  const scriptHasWeather = weatherScriptHasWeather(conditions.weatherScript);
  const setPiece = useSetPiece(state.currentSegmentIndex);
  const isTightCanyon = setPiece.kind === 'slot';
  const waterfallFxIntensity = setPiece.intensity;
  // A clocked run's frames come from its own clock (#660 C, #671). Loaded before such a run can start (useGamePhase).
  const clockedFor = clockedRunOwner();
  const RunStage = clockedFor && runStageFor(clockedFor);
  // An expedition (#684) starts under its own mount of this scene, so whether this is one never changes.
  const expedition = getExpeditionView().seed !== null;
  // Either is one run: again means a new one, not this one put back to its start.
  const again = (clockedFor || expedition) && onRestartRun ? onRestartRun : null;

  return (
    <>
      {state.noPointerLock && <HeadlessSkySphere />}

      {debug.isStageEnabled('visualization') && <EnhancedSky />}

      {/* The fixed-step gameplay clock (−90): weather, sky clock, biome detection, survival, scoring, the physics step. */}
      <SimCoreTick debug={debug} vehicleRef={state.vehicleRef} />
      {/* Keeps the weather director's ambient in step with the biome (SimCore steps the director). */}
      <WeatherDirectorTick />
      {/* Places the sun for the sky clock SimCore advances, for every reader below. */}
      <SkyClockTick />

      <SceneLighting
        biome={state.biome}
        currentSegmentIndex={state.currentSegmentIndex}
        playerVelocityRef={state.playerVelocityRef}
        enabled={debug.isStageEnabled('visualization')}
      />

      {worldEnabled && (
        <WaterReflectionLayer
          enabled={debug.isStageEnabled('worldSystems')}
          enableReflections={lodConfig.enableReflections}
        />
      )}
      {worldEnabled && <VisualWaterFieldLayer enabled={debug.isStageEnabled('worldSystems')} />}

      {worldEnabled && debug.isStageEnabled('physics') && (
        <PhysicsStage debug={state.isDebug || state.physicsDebugEnabled}>
          {(debug.debugEnabled || isCleanTestMode()) && (
            <Suspense fallback={null}>
              <PhysicsPerfMonitor />
            </Suspense>
          )}
          {/* Ticks the input hub at priority −100, ahead of the vehicle step. */}
          <InputHubTick isRunLive={() => isScriptedRunLive(state.vehicleRef.current)} />
          {RunStage && <RunStage vehicleRef={state.vehicleRef} />}
          {!state.noPointerLock && !isTouchInputMode() && (
            <>
              <PointerLockControls makeDefault onLock={() => {}} {...({ lockOnClick: true } as object)} />
              <SettingsLookSync />
            </>
          )}

          <VehicleMount
            vehicleType={state.vehicleType}
            vehicleRef={state.vehicleRef}
            wasmWaterTest={state.wasmWaterTest}
            physicsDebugEnabled={state.physicsDebugEnabled}
            wireframeDebug={wireframeDebug}
            cleanTest={cleanTest}
          />

          <WaterPhysicsEffects
            vehicleRef={state.vehicleRef}
            vehicleType={state.vehicleType}
            enabled={debug.isStageEnabled('worldSystems')}
            wasmWaterTest={state.wasmWaterTest}
          />

          {/* Spatial portage / cache markers for the active map (survival v2). */}
          <SurvivalMarkers />
          {guideRibbon && (
            <Suspense fallback={null}>
              <GuideRibbon />
            </Suspense>
          )}
          {hazardsUp && (
            <Suspense fallback={null}>
              <HazardTelegraph />
            </Suspense>
          )}
          {expedition && (
            <Suspense fallback={null}>
              <ExpeditionStage vehicleRef={state.vehicleRef} />
            </Suspense>
          )}
          {photoOpen && (
            <Suspense fallback={null}>
              <PhotoStage />
            </Suspense>
          )}

          <LevelFragments castShadow={lodQuality !== 'high'} />
          <PillarDustVFX />
          <WindLeaves />
          {/* In a race the other boat on the river is the friend's (RaceStage), not a recording. */}
          {!isRaceRun() && <GhostReplayer />}

          <FlowForecast
            temperature={conditions.temperature}
            snowpackIndex={conditions.snowpackIndex}
            damReleaseSchedule={DAM_RELEASE_SCHEDULE}
            startHour={state.launchHour}
            onForecastChange={state.setForecastSamples}
          />
          {debug.isStageEnabled('dataProcessing') &&
            (state.levelUrl ? (
              <Suspense fallback={null}>
                <LevelLoader
                  levelUrl={state.levelUrl}
                  onLoad={state.handleLevelLoad}
                  onError={state.handleLevelError}
                  showLoader={false}
                  showError={false}
                  raftRef={state.vehicleRef}
                  onBiomeChange={state.handleBiomeChange}
                  forecastSamples={state.forecastSamples}
                />
              </Suspense>
            ) : state.userRiver ? (
              <Suspense fallback={null}>
                <LevelLoader
                  key={state.userRiver.hash}
                  levelData={state.userRiver.level}
                  levelId={`river-${state.userRiver.hash}`}
                  onLoad={state.handleLevelLoad}
                  onError={state.handleLevelError}
                  showLoader={false}
                  showError={false}
                  raftRef={state.vehicleRef}
                  onBiomeChange={state.handleBiomeChange}
                  forecastSamples={state.forecastSamples}
                />
              </Suspense>
            ) : state.reachId ? (
              <Suspense fallback={null}>
                <ReachManager
                  playerRef={state.vehicleRef}
                  onBiomeChange={state.handleBiomeChange}
                  forecastSamples={state.forecastSamples}
                  reachId={state.reachId}
                  onLoadingChange={state.setReachLoading}
                  onError={state.setReachError}
                  retryKey={state.reachRetryKey}
                />
              </Suspense>
            ) : (
              <>
                <TrackManager
                  ref={state.trackManagerRef}
                  key={state.defaultMapRunKey}
                  onBiomeChange={state.handleBiomeChange}
                  raftRef={state.vehicleRef}
                  forecastSamples={state.forecastSamples}
                  startIndex={state.activeDefaultMap.startIndex}
                  mapId={state.activeDefaultMapId}
                  seamlessJourney={state.seamlessJourney}
                  onSeamlessHandoff={state.handleSeamlessHandoffFromTrack}
                />
                {/* Speed wind for default (non-Reach) maps — Reach path gets it via ReactiveAudio. */}
                <SpeedWindAudio targetRef={state.vehicleRef} />
                {/* The river's own voice, from the SWE field (riverVoice.ts) — same split as the wind. */}
                <RiverVoiceAudio targetRef={state.vehicleRef} />
                {/* The run's weather on the campaign maps (#464). An all-clear script
                    mounts nothing, so a clear run's lighting and fog are untouched. */}
                {scriptHasWeather && <WeatherSystem targetRef={state.vehicleRef} />}
              </>
            ))}
        </PhysicsStage>
      )}

      {worldEnabled && debug.isStageEnabled('postProcessing') && (
        <>
          {/* Lent to the pipeline's render and taken back: the camera the sim reads never shakes. */}
          <CameraShake />
          <PostProcessingPipeline
            quality={state.quality}
            vehicleRef={state.vehicleRef}
            isTightCanyon={isTightCanyon}
            waterfallIntensity={waterfallFxIntensity}
          />
        </>
      )}

      <ExperienceUI
        enabled={debug.isStageEnabled('uiOverlay')}
        cleanTest={cleanTest}
        forecastSamples={state.forecastSamples}
        launchHour={state.launchHour}
        damReleaseSchedule={DAM_RELEASE_SCHEDULE}
        isWipeout={state.isWipeout}
        isJourneyComplete={state.isJourneyComplete}
        onRespawn={state.handleRespawn}
        // A clocked run is one run on one clock, and nothing continues from it.
        onRestartJourney={again ?? state.handleDefaultJourneyAction}
        onLoopMap={again ?? state.handleLoopCurrentMap}
        onNewExpedition={onNewExpedition}
        onContinueJourney={state.canContinueDefaultMap && !clockedFor ? state.handleContinueJourney : undefined}
        onReturnToMenu={state.handleReturnToMenu}
        mapId={state.activeDefaultMapId}
        continueMapId={state.continueMapId}
        isFinalMap={state.isFinalMap}
        ghostBestScore={state.ghostBestScore}
        isLoadingLevel={state.isLoadingLevel}
        reachLoading={state.reachLoading}
        levelLoadError={state.levelLoadError}
        onDismissLevelError={() => state.setLevelLoadError(null)}
        onRetryLevel={() => {
          state.setLevelLoadError(null);
          state.setIsLoadingLevel(true);
          state.setLoadedLevelState(null);
        }}
        reachError={state.reachError}
        onRetryReach={() => {
          state.setReachError(null);
          state.setReachRetryKey((k) => k + 1);
        }}
        onDismissReachError={() => state.setReachError(null)}
      />
    </>
  );
}
