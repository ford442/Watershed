import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { queryFlags } from './config/queryFlags';
import { isGpuLossDebugEnabled } from './rendering/gpuLossRecovery';
import { startNativeWasmPrefetch } from './systems/water/wasmLoader';
import { bootStore } from './systems/persistence/store';
import { captureInstallPrompt } from './platform/installPrompt';
import { loadLevels } from './maps/levelStore';

// watershed_native.wasm: index.html preloads it; this one fetch consumes the
// preload and holds the bytes for whichever owner loads the module — transferred
// to the sim worker in INIT, so the session downloads it once (#554 B.4).
startNativeWasmPrefetch();

// The bundled levels are their own chunk (#680 D). Asked for now; the menu draws without it, and
// no run starts before it (App's bootReady).
loadLevels().catch((error: unknown) => console.error('[index] the level chunk failed to load', error));

// The browser may offer install before React mounts (#597 E.3): keep the event for the menu.
captureInstallPrompt();
// The service worker, once it takes the first visit, caches what that visit fetched
// before it was in control, read from resource timing (platform/serviceWorker.ts).
performance.setResourceTimingBufferSize?.(600);

// `window.__watershed` (the harness's diagnostics object) is a lazy chunk behind its flags (#535 C).
if (queryFlags().debugGlobals || queryFlags().wasmWaterTest || isGpuLossDebugEnabled()) {
  import('./harness/debugApi').then(
    (m) => m.installDebugApi(),
    (error: unknown) => console.warn('[index] debug API chunk failed to load', error),
  );
}

// The one timeline (#559 D): `?trace=1` records from boot (lazy — the entry chunk
// holds only the probes). `?debug=1` gets the F3 panel's Record button instead.
if (queryFlags().trace) {
  import('./debug/trace/traceControl').then(
    (m) => m.startBootTrace(),
    (error: unknown) => console.warn('[index] trace chunk failed to load', error),
  );
}

// Global error handlers to catch silent failures
window.onerror = (message, source, lineno, colno, error) => {
  console.error('[Global Error Handler]', {
    message,
    source,
    lineno,
    colno,
    error
  });
  return false;
};

window.addEventListener('unhandledrejection', (event) => {
  console.error('[Unhandled Promise Rejection]', event.reason);
  console.error('[Promise]', event.promise);
});

// Rapier needs no pre-init here: <PhysicsStage> suspends on loadRapier().
function mount(): void {
  const rootElement = document.getElementById('root');
  if (!rootElement) {
    console.error('[index.tsx] FATAL: Root element not found!');
    const errorDiv = document.createElement('div');
    errorDiv.style.cssText = 'color: red; font-size: 20px; padding: 20px;';
    errorDiv.textContent = 'ERROR: Root element #root not found in DOM';
    document.body.appendChild(errorDiv);
  } else {
    const root = ReactDOM.createRoot(rootElement as HTMLElement);
    root.render(<App />);
  }
}

// The saved data (IndexedDB, #597 E.1) is read once, before anything reads it:
// the settings rehydrate, the save and the renderer preference all read it
// synchronously during the first render. bootStore never rejects — a missing or
// slow IndexedDB boots on localStorage — and the WASM prefetch above is already
// in flight, so the wait (one transaction, a few ms) overlaps the downloads.
void bootStore().then(mount, mount);
