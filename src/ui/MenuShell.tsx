/**
 * MenuShell.tsx — the game-phase overlays over the Canvas, split out of App
 * (#521 C1): the boot loader, Start / Pause menus, the Options panel, and the
 * touch layer. State and transitions live in `useGamePhase`.
 */
import React from 'react';
import { Loader } from '../components/Loader';
import { StartMenu } from '../components/StartMenu';
import { preloadEnvironmentExtras } from '../components/Environment/lazyExtras';
import { isTouchInputMode } from '../input/touchMode';
import { runClockHoldsFrames } from '../input/fixedClock';
import { lazyComponent } from '../utils/lazyComponent';
import { leagueChunks } from './league/leagueChunks';
import { raceRoom } from '../race/raceRoomChunk';
import type { GamePhaseState } from './useGamePhase';
import { useT } from '../i18n/useT';

// Menus and overlays that only mount on a user action or a flag stay out of the entry chunk.
// `preloadOverlays` (idle, once the app is up) fetches the two a player is likely to open, so
// the first PAUSE / OPTIONS click finds them loaded instead of suspending.
const PauseMenuChunk = lazyComponent(() => import('../components/PauseMenu'));
const SettingsPanelChunk = lazyComponent(() => import('./SettingsPanel'));
const PauseMenu = PauseMenuChunk.Component;
const SettingsPanel = SettingsPanelChunk.Component;
// Touch devices only (#486 C): everyone else never fetches the on-screen controls.
const TouchControlsChunk = lazyComponent(() => import('../components/TouchControls'));
const TouchControls = TouchControlsChunk.Component;
// Wake lock, the fullscreen key and its Esc: nothing to draw, nothing on the entry.
const SessionComforts = lazyComponent(() => import('./SessionComforts')).Component;
// The River Workshop (src/workshop/): one lazy chunk, fetched when the player opens it
// (`workshopMaxBytes` in build-budget.json). Its editor Canvas and drei controls never ride the entry.
const WorkshopChunk = lazyComponent(() => import('../workshop/Workshop'));
const Workshop = WorkshopChunk.Component;
// The Journey screen (#611): River Stones and unlocks, with the ledger's rules in its chunk.
const JourneyPanelChunk = lazyComponent(() => import('./JourneyPanel'));
const JourneyPanel = JourneyPanelChunk.Component;
// The History screen (#578): the last runs per map, charted; its aggregates load with it.
const HistoryPanelChunk = lazyComponent(() => import('./HistoryPanel'));
// The Expedition panel (#684): the river's number and its day, from the generator, so that rides with it.
const ExpeditionPanelChunk = lazyComponent(() => import('./expedition/ExpeditionPanel'));
const ExpeditionPanel = ExpeditionPanelChunk.Component;
// Photo mode (E.1): opened from the Pause menu, so its chunk waits for that.
const PhotoPanelChunk = lazyComponent(() => import('./PhotoPanel'));
const PhotoPanel = PhotoPanelChunk.Component;
const HistoryPanel = HistoryPanelChunk.Component;
export function preloadOverlays() {
  PauseMenuChunk.preload();
  SettingsPanelChunk.preload();
  if (isTouchInputMode()) TouchControlsChunk.preload();
  // Fauna / biome props / set pieces (Environment/extras.ts) a segment mounts after the menu.
  preloadEnvironmentExtras();
}

/** Touch layer (#486 C): only while the run is live. Unmounting it on pause releases every finger. */
export function TouchLayer({ game }: { game: GamePhaseState }) {
  const { phase, worldEnabled } = game;
  const touchMode = isTouchInputMode();
  const t = useT();
  return (
    <>
      {touchMode && phase === 'playing' && worldEnabled && (
        <React.Suspense fallback={null}>
          <TouchControls />
        </React.Suspense>
      )}
      {touchMode && phase === 'playing' && <div className="landscape-hint" role="note">{t('shell.rotate')}</div>}
    </>
  );
}

interface MenuShellProps {
  game: GamePhaseState;
  /** The `uiOverlay` debug stage: off hides every overlay. */
  overlaysEnabled: boolean;
  /** `?no-pointer-lock` harness runs skip the loader. */
  skipLoader: boolean;
  canvasReady: boolean;
  bootReady: boolean;
}

export function MenuShell({ game, overlaysEnabled, skipLoader, canvasReady, bootReady }: MenuShellProps) {
  const { phase, settingsOpen, setSettingsOpen, journeyOpen, setJourneyOpen, historyOpen, setHistoryOpen, expeditionOpen, setExpeditionOpen, leagueOpen, setLeagueOpen, worldEnabled, workshop } = game;
  const t = useT();
  if (!overlaysEnabled) return null;
  const workshopOpen = workshop.open && phase === 'menu';
  const journeyShown = journeyOpen && phase === 'menu' && !settingsOpen && !workshopOpen;
  const historyShown = historyOpen && phase === 'menu' && !settingsOpen && !workshopOpen && !journeyShown;
  const expeditionShown = expeditionOpen && phase === 'menu' && !settingsOpen && !workshopOpen && !journeyShown && !historyShown;
  const Boards = leagueOpen && phase === 'menu' && !settingsOpen && !workshopOpen ? leagueChunks?.Boards.Component : undefined;
  // The race room (#671) is loaded before it opens (useGamePhase), and stays up over the run raced from it.
  const RaceRoom = game.raceOpen ? raceRoom.get()?.RaceRoom : undefined;
  return (
    <>
      <React.Suspense fallback={null}>
        <SessionComforts playing={phase === 'playing'} />
      </React.Suspense>
      {/* Asset loading overlay */}
      {!skipLoader && (
        <Loader gamePhase={phase} canvasReady={canvasReady} worldEnabled={worldEnabled} />
      )}

      {/* Goal 4: Start Menu — shown before first run */}
      {phase === 'menu' && !settingsOpen && !workshopOpen && !journeyShown && !historyShown && !expeditionShown && !Boards && !RaceRoom && (
        <StartMenu
          onStart={game.handleStart}
          selectedMapId={game.selectedMapId}
          onSelectMap={game.handleSelectMap}
          onOpenOptions={() => setSettingsOpen(true)}
          onOpenWorkshop={game.openWorkshop}
          onPreloadWorkshop={WorkshopChunk.preload}
          onOpenJourney={() => setJourneyOpen(true)}
          onPreloadJourney={JourneyPanelChunk.preload}
          onOpenHistory={() => setHistoryOpen(true)}
          onPreloadHistory={HistoryPanelChunk.preload}
          onOpenExpedition={() => setExpeditionOpen(true)}
          onPreloadExpedition={ExpeditionPanelChunk.preload}
          onOpenLeague={() => setLeagueOpen(true)}
          onOpenRace={game.openRace}
          raceFailed={game.raceFailed}
          bootReady={bootReady}
        />
      )}
      {/* Journey — River Stones and unlocks (#611), in the start menu's place */}
      {journeyShown && (
        <div className="settings-panel-overlay journey-overlay">
          <React.Suspense fallback={null}>
            <JourneyPanel onClose={() => setJourneyOpen(false)} />
          </React.Suspense>
        </div>
      )}
      {/* History — recent runs, charted (#578), in the start menu's place */}
      {historyShown && (
        <React.Suspense fallback={null}>
          <HistoryPanel onClose={() => setHistoryOpen(false)} />
        </React.Suspense>
      )}
      {/* Expedition (#684), in the start menu's place */}
      {expeditionShown && (
        <div className="settings-panel-overlay">
          <React.Suspense fallback={null}>
            <ExpeditionPanel onClose={() => setExpeditionOpen(false)} onStart={game.handleStart} bootReady={bootReady} />
          </React.Suspense>
        </div>
      )}
      {/* The Ghost League's boards (#660), in the start menu's place */}
      {Boards && (
        <React.Suspense fallback={null}>
          <Boards onClose={() => setLeagueOpen(false)} onStart={game.handleStart} />
        </React.Suspense>
      )}
      {/* Race a friend (#671): the lobby in the start menu's place, the race's own readout over the run */}
      {RaceRoom && <RaceRoom game={game} bootReady={bootReady} />}
      {/* River Workshop — over the idle menu scene, on its own Canvas */}
      {workshopOpen && (
        <React.Suspense fallback={<div className="workshop-root"><p className="workshop-start">{t('shell.workshopLoading')}</p></div>}>
          <Workshop seed={workshop.seed} onClose={game.closeWorkshop} onTestRun={game.startTestRun} />
        </React.Suspense>
      )}
      {/* Goal 4: Pause Menu — shown when pointer lock is lost during play */}
      {phase === 'paused' && !settingsOpen && !game.photoOpen && (
        <React.Suspense fallback={null}>
          <PauseMenu
            onResume={game.handleResume}
            onRestart={game.handleRestart}
            onQuit={game.handleQuit}
            onOpenOptions={() => setSettingsOpen(true)}
            // A clocked run draws only when it steps: its paused frame has no camera to fly.
            onOpenPhoto={runClockHoldsFrames() ? undefined : () => game.setPhotoOpen(true)}
            onPreloadPhoto={PhotoPanelChunk.preload}
          />
        </React.Suspense>
      )}
      {/* Photo mode — a free camera over the paused run; the sim never resumes */}
      {phase === 'paused' && game.photoOpen && !settingsOpen && (
        <React.Suspense fallback={null}>
          <PhotoPanel onClose={() => game.setPhotoOpen(false)} />
        </React.Suspense>
      )}
      {/* Options — reachable from StartMenu and PauseMenu. Rendered in the
          unlocked (menu/paused) state so key/mouse capture never fights
          pointer lock. Closing returns to the parent menu; from the pause
          menu that lands on RESUME, which re-locks on the user's click. */}
      {settingsOpen && (phase === 'menu' || phase === 'paused') && (
        <div className="settings-panel-overlay">
          <React.Suspense fallback={null}>
            <SettingsPanel onClose={() => setSettingsOpen(false)} />
          </React.Suspense>
        </div>
      )}
    </>
  );
}
