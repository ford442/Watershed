/**
 * App.tsx — composition only (#521 C1). The parts:
 *
 *   boot/     useRendererBoot + RendererBoot — graphics negotiation, the boot
 *             crash guard, the Canvas and its renderer notices
 *   ui/       useGamePhase + MenuShell — menu / playing / paused and the
 *             overlays that show it
 *   harness/  dev and test switches (`?debug`, `?cleanTest`, `?replay`,
 *             `?river`, `?screenshot`, …) — their code fetched behind the flags
 *   workshop/ the River Workshop, a lazy chunk MenuShell draws over the menu
 *             (`?editor=1` opens it at boot)
 *
 * Every hook runs before the unsupported-tier branch, so their
 * effects (persistence, settings rehydration, the boot clamps) run on every
 * page, as they always have.
 */
import React, { useEffect, useSyncExternalStore } from 'react';
import Experience from './Experience';
import ErrorBoundary from './components/ErrorBoundary';
import GraphicsUnsupported from './components/GraphicsUnsupported';
import { QualitySync, SettingsSync } from './ui/SettingsSync';
import { useDebugStages } from './debug/debugStages';
import { whenIdle } from './utils/whenIdle';
import { lazyComponent } from './utils/lazyComponent';
import { LEAGUE_URL } from './config/league';
import { RendererBoot, RendererBootNotices } from './boot/RendererBoot';
import { useRendererBoot, type GraphicsBoot } from './boot/useRendererBoot';
import { MenuShell, TouchLayer, preloadOverlays } from './ui/MenuShell';
import { useGamePhase } from './ui/useGamePhase';
import { useDevToggles } from './harness/useDevToggles';
import { useHarnessAutostart } from './harness/useHarnessAutostart';
import { queryFlags } from './config/queryFlags';
import { levelsReady, subscribeLevels } from './maps/levelStore';
import './style.css';

export type { GraphicsBoot } from './boot/useRendererBoot';

// `?debug=1` / `?sweDebug=1` only (#485 C): a player never fetches the inspector.
const DevOverlays = lazyComponent(() => import('./harness/DevOverlays')).Component;
// The installable, offline shell (#597 E): decided at idle, in its own chunk; a harness
// or dev page fetches that decision and nothing else (platform/startPlatform.ts).
const startPlatformAtIdle = () =>
  whenIdle(() => {
    import('./platform/startPlatform')
      .then((m) => m.startPlatform())
      .catch((error: unknown) => console.warn('[platform] offline shell unavailable', error));
  });

// The Ghost League (#660 C), in a build that has one: sends what an earlier visit queued.
const startLeagueAtIdle = () =>
  LEAGUE_URL !== ''
    ? whenIdle(() => {
        import('./systems/league/startLeague')
          .then((m) => m.startLeague())
          .catch((error: unknown) => console.warn('[league] unavailable this visit', error));
      })
    : undefined;

export interface AppProps {
  /** Test seam: pre-negotiated graphics boot. Production negotiates its own. */
  graphicsBoot?: GraphicsBoot;
}

function App({ graphicsBoot }: AppProps = {}) {
  const debug = useDebugStages();
  useEffect(() => whenIdle(preloadOverlays), []);
  useEffect(startPlatformAtIdle, []);
  useEffect(startLeagueAtIdle, []);
  // Boot first: its quality clamps run before the session rehydrates settings.
  const boot = useRendererBoot(graphicsBoot);
  // Nothing starts a run before the renderer has drawn and the levels are in (maps/levelStore.ts).
  const levelsIn = useSyncExternalStore(subscribeLevels, levelsReady);
  const bootReady = boot.bootReady && levelsIn;
  const game = useGamePhase(debug, bootReady);
  const dev = useDevToggles(debug);
  useHarnessAutostart(game, bootReady);

  // No WebGL2 by any attempt: render static DOM and mount nothing. R3F, Rapier's
  // WASM world, the treadmill, and audio all assume a renderer exists, and
  // starting them anyway is what produced the infinite loader.
  if (boot.capability.tier === 'unsupported') {
    return (
      <ErrorBoundary>
        <GraphicsUnsupported
          statusMessage={boot.capability.statusMessage}
          attributesRejected={boot.capability.reason === 'attributes-rejected'}
        />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <>
          <QualitySync />
          <SettingsSync key={game.runEpoch} />
          <RendererBoot
            boot={boot}
            // The River Workshop covers the menu with its own Canvas: stop drawing the
            // game's under it — once booted, so BootHealthSentinel has had its frame.
            idle={game.workshop.open && game.phase === 'menu' && boot.bootReady}
            onCreated={() => { void debug.runStage('visualization', () => undefined); }}>
            <Experience
              key={game.runEpoch}
              debug={debug}
              physicsDebug={dev.physicsDebug}
              rendererPreference={boot.rendererPreference}
              wireframeDebug={dev.wireframeDebug}
              cleanTest={dev.cleanTest}
              worldEnabled={game.worldEnabled}
              mapId={game.selectedMapId}
              onMapChange={game.handleSelectMap}
              onReturnToMenu={game.handleReturnToMenu}
              onRestartRun={game.handleRestart}
              onNewExpedition={game.handleNewExpedition}
              launchHour={game.activeLaunchHour}
            />
          </RendererBoot>
          <TouchLayer game={game} />
          <RendererBootNotices boot={boot} cleanTest={dev.cleanTest} />
          <MenuShell
            game={game}
            overlaysEnabled={debug.isStageEnabled('uiOverlay') && !queryFlags().bench}
            skipLoader={dev.skipLoader}
            canvasReady={boot.canvasReady}
            bootReady={bootReady}
          />
          {(dev.sweDebug || debug.debugEnabled) && (
            <React.Suspense fallback={null}>
              <DevOverlays debug={debug} dev={dev} boot={boot} />
            </React.Suspense>
          )}
      </>
    </ErrorBoundary>
  );
}

export default App;
