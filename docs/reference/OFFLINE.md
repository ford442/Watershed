# Saved data and the offline shell (#597 E)

The game installs as an app and, after one online visit, boots and plays with no network. Three
parts: one device store for saved data, a service worker with a precache, and the install offer.
Nothing here needs cross-origin isolation: no COOP / COEP (owner rule; `public/.htaccess` unsets them).

## Saved data — `src/systems/persistence/store.ts` (E.1)

- **One namespace in IndexedDB** (database `watershed`, object store `kv`, via idb-keyval). Every
  key the game keeps is in `STORE_KEYS`: the save (bests, PB / rival ghosts, campaign, eroded bed),
  settings, Workshop rivers, the Journey (River Stones, unlocks, equipped cosmetics), renderer /
  material preference, safe-graphics badge, debug stages.
  ESLint owns `localStorage` to `store.ts`; a new key is added to `STORE_KEYS` and migrates by itself.
- **Synchronous reads.** `bootStore()` reads the whole namespace before React mounts (`index.tsx`)
  and `storeGet` serves that snapshot. `storeSet` / `storeRemove` update it at once; IndexedDB gets the
  write a microtask later, batched (`flushStore()` awaits it).
- **Migration, once.** The first boot that finds no marker copies every `STORE_KEYS` key out of
  `localStorage` in one transaction with the marker. The `localStorage` copies stay (a rollback still
  finds its save); IndexedDB wins where both hold a key.
- **Fallback.** No IndexedDB, a failed open or no answer within 2.5 s: the session reads and writes
  `localStorage` as before (memory if that refuses). A late open never marks the namespace migrated.
- **Eviction.** An installed app asks for persistent storage (`installPrompt.ts`); a tab does not (it
  would prompt).

## Service worker — `src/platform/` (E.2)

| File | Role |
|------|------|
| `sw.ts` | The worker, built by vite-plugin-pwa (`injectManifest`) to `build/sw.js`. Workbox precache + navigation route + runtime routes |
| `swRoutes.ts` | Pure: which runtime cache a request goes to (hashed chunks, pack manifests / stamped pack files, media) |
| `swPolicy.ts` | Pure: register / unregister / skip for this page |
| `startPlatform.ts` | Lazy chunk App fetches at idle; applies the policy, fetches `serviceWorker.ts` only to register |
| `serviceWorker.ts` | Lazy: `registerSW` (workbox-window), the update / offline-ready notices, the cache warm-up |
| `swStatus.ts` + `src/ui/ServiceWorkerToast.tsx` | The notice, in a React root of its own (never re-renders the game) |
| `scripts/precache-plan.mjs` | What the precache holds (below); `vite.config.ts` hands it to the plugin |

**Precache** (install, in the background once the game is up): `index.html`, the web manifest, the
page icon, the WASM pair, the `core` pack, and the *play closure* of `assets/`: the boot path plus
every lazy chunk reachable from it, so a first visit that only saw the menu still starts a run
offline. `PRECACHE_OPT_IN` leaves out the opt-in GPU backends (three's node renderer, TSL materials
and post chain, `?swe=wgsl`, native-WebGPU chores) and the Workshop's Verify river worker (it needs
the page's WASM pair, which is precached, but is only fetched on a Verify click). Budget: `precacheMaxBytes` in `build-budget.json`.

**Runtime caches**: hashed chunks cache-first; pack manifests network-first; stamped pack files
cache-first; textures / sounds / levels stale-while-revalidate. All match with `ignoreVary` (a module
script's request carries `Origin`, the server may vary on it). What the first visit fetched before the
worker controlled the page is posted to it (`WATERSHED_CACHE_URLS`) and cached through the same routes.

**Updates** wait: a new worker installs beside the old one and the notice offers Reload / Later;
Reload sends `SKIP_WAITING`. The first install takes the page (`clientsClaim`) so the rest of that
visit is cached too.

**Who registers**: a player's production page. Dev never. Automation (`navigator.webdriver`: every
smoke) skips it so the smokes fetch what they always fetched; `?sw=1` opts a page in. `?sw=0`
unregisters the worker scoped to the game's directory (the player's escape hatch).

**The Ghost League** (#660 C, only in a build with `VITE_LEAGUE_URL`): a finished league run is queued in the
device store first (`systems/league/submitQueue.ts`) and sent at the finish, on `online` and on the next visit.
Where the browser has Background Sync, `swLeague.ts` also keeps a submission that failed for lack of a
network and sends it after the tab is gone (`workbox-background-sync`); the service answers the same run
twice with one receipt. The run clock is precached, so a league run can be played offline; the boards
are not (`PRECACHE_LEAGUE_OPT_IN`). Without the variable, `sw.js` has none of this.

**Race a friend** (#671): the race room's chunk is not precached (`PRECACHE_OPT_IN`), since a race needs a network
([`RACE.md`](./RACE.md)). Offline, the button says the room could not be loaded.

## Install — E.3

`index.tsx` calls `captureInstallPrompt()` before React mounts (Chromium's `beforeinstallprompt` can
fire early); the Start menu shows **INSTALL** while an offer is held. Browsers without the event
(Safari, Firefox) use their own menus with the same manifest. Icons: `assets/icons/icon.svg` →
`pnpm build:icons` → `public/icons/` (committed).

## Checks

| Check | What it proves |
|-------|----------------|
| `pnpm test` | store + migration from every key, routes, policy, install prompt, notice, precache plan |
| `pnpm build` + `check-build-manifest.mjs --budget` | entry / boot JS ceilings hold; precache size; index.html, entry and every boot chunk precached |
| `pnpm test:offline-smoke` | its own preview: install, scope, Chrome's installability check, the notice's axe run; then the server stops and a fresh tab boots to the menu and starts a run: the menu must have left **and** the run be live (the body moved, the InputHub ticked, the run clock advanced, still true after the lazy chunks settle). A run that does not come up is a failure; there is no "skipped" |
| `pnpm test:a11y` | the Start menu with INSTALL at 100 / 200 % |
| `pnpm verify:deploy` | live: manifest link / start_url / scope / icons, `sw.js` and every precached file as built, no-cache on both, a real install in headless Chrome with the directory as scope |

### Why the offline smoke used to pass with the menu up (#639 C.2)

Its "run started" step waited for `window.__watershedScreenshot`, which the scene publishes when it mounts, before any
run. And the click that was meant to start the run was swallowed: the START button re-disables itself ("PREPARING…") for
several seconds a moment after it first arms (`bootReady` is `canvasReady && !useProgress().active`, and the world's assets
start loading), and `.click()` on a disabled button dispatches nothing. Measured with a click spy and a 250 ms poll: enabled
at 0.8 s, disabled from 2.6 s to 9.8 s, and a click on an enabled button took the menu out in under a frame. The smoke's
click, 2 s after the first enabled reading, landed in that window. So the menu was not slow to leave; it was never told to.

The smoke now clicks only while the button is enabled (check and click in one `evaluate`), requires the menu to leave, then
requires a live run from the harness telemetry. `simTimeSec` is the scripted stepper's clock and stays 0 on a free-running
page, so the signals are the body's position, `hubTicks` and `ghostElapsedMs` (the ghost recorder's run clock: the frames' delta
accumulated at 10 Hz, and only while a run is recording). Broken on purpose, the old smoke passed and this one failed with the Start button's `onClick` a no-op ("menu still up
after 8 click(s)") and with the world never mounting ("menu left but no live run within 90 s").
