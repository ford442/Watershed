import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA, type ManifestOptions } from 'vite-plugin-pwa';
import { PRECACHE_GLOBS, precacheTransform } from './scripts/precache-plan.mjs';

function readWasmArtifactStamp(): string {
  const stampFile = path.resolve('src/systems/water/wasmArtifactStamp.ts');
  try {
    const source = fs.readFileSync(stampFile, 'utf8');
    const match = source.match(/WASM_ARTIFACT_STAMP = '([^']+)'/);
    if (match) return match[1];
  } catch {
    /* stamp file missing in a fresh checkout before build:wasm */
  }
  return 'unknown';
}

/** The chunk ceiling lives in build-budget.json so `vite build` warnings and the CI
 *  gate (scripts/check-build-manifest.mjs --budget) cannot disagree (#485 D). Vite
 *  compares chunk size / 1000 against `chunkSizeWarningLimit`, i.e. decimal kB. */
const CHUNK_BUDGET_KB = Math.ceil(
  (JSON.parse(fs.readFileSync(path.resolve('build-budget.json'), 'utf8')) as { chunkMaxBytes: number }).chunkMaxBytes / 1000,
);

function shortGitSha(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/** Short SHA + WASM stamp + ISO time + an unpadded 0–255 nonce.
 *  ISO-8601 with milliseconds is fixed-width (two builds measured 807/820
 *  with identical lengths). The nonce is 1–3 decimal digits so index.html
 *  byte length moves, which is what Mechanism 2's size-skip keys on.
 *  Phase C also never size-skips index.html. */
const BUILD_IDENTITY = `${shortGitSha()} ${readWasmArtifactStamp()} ${new Date().toISOString()} n${randomBytes(1)[0]}`;

function buildIdentityPlugin(identity: string): Plugin {
  return {
    name: 'watershed-build-identity',
    transformIndexHtml(html) {
      return html.replaceAll('__WATERSHED_BUILD_ID__', identity);
    },
    writeBundle() {
      // writeBundle is production-build only. closeBundle also fires from
      // Vitest's Vite pipeline and would desync build/BUILD_ID from index.html.
      const outDir = path.resolve('build');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'BUILD_ID'), `${identity}\n`, 'utf8');
    },
  };
}

/** `pnpm dev` with `?isolated=1` (#502 E): COOP/COEP for a local
 *  SharedArrayBuffer experiment only (the wasm threads variant was retired in
 *  #533; nothing shipped needs isolation). The headers ride on the document that
 *  asks and on what it loads (its Referer carries the flag) — dedicated workers
 *  included, which must send COEP themselves to load under require-corp.
 *  Default dev, preview and production are not isolated. */
function devIsolationOptInPlugin(): Plugin {
  const wantsIsolation = (value: string | undefined) => {
    if (!value) return false;
    try {
      return new URL(value, 'http://localhost').searchParams.get('isolated') === '1';
    } catch {
      return false;
    }
  };
  return {
    name: 'watershed-dev-isolation-opt-in',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (wantsIsolation(req.url) || wantsIsolation(req.headers.referer)) {
          res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
          res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        }
        next();
      });
    },
  };
}

/** `build.sourcemap: 'hidden'` writes `*.map` next to the chunks without a
 *  sourceMappingURL comment. Move them out of build/ so the deploy zip and
 *  check-build-manifest never see them; keep them in build-sourcemaps/ to
 *  symbolicate field crashes (#465 B). */
function sourcemapsOutOfBuildPlugin(): Plugin {
  return {
    name: 'watershed-sourcemaps-out-of-build',
    apply: 'build',
    writeBundle(options) {
      const outDir = path.resolve(options.dir ?? 'build');
      const mapsDir = path.resolve('build-sourcemaps');
      fs.rmSync(mapsDir, { recursive: true, force: true });
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const from = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(from);
          } else if (entry.name.endsWith('.map')) {
            const to = path.join(mapsDir, path.relative(outDir, from));
            fs.mkdirSync(path.dirname(to), { recursive: true });
            fs.renameSync(from, to);
          }
        }
      };
      walk(outDir);
      // The shipped wasm's symbol map (#502 B) sits with the JS maps, named by
      // the pair stamp so a field trap is symbolicated against the exact
      // binary: node scripts/wasm-symbolicate.mjs <stack>.
      const symbols = path.resolve('emscripten/watershed_native.symbols');
      if (fs.existsSync(symbols)) {
        const stamp = /WASM_ARTIFACT_STAMP = '([0-9a-f]+)'/.exec(
          fs.readFileSync(path.resolve('src/systems/water/wasmArtifactStamp.ts'), 'utf8'),
        )?.[1] ?? 'unstamped';
        fs.mkdirSync(mapsDir, { recursive: true });
        fs.copyFileSync(symbols, path.join(mapsDir, `watershed_native.${stamp}.symbols`));
      }
    },
  };
}

/** One Rapier wasm, shipped once, as a real hashed asset (#485 B).
 *
 *  `@dimforge/rapier3d-compat` inlines its 1.57 MB `.wasm` as a 2.09 M-char
 *  base64 literal and decodes it in `init()`. Bundled into both the main-thread
 *  `<Physics>` world and `physics/rapier.worker.ts`, that was two copies of the
 *  bytes as JS text (+33 %, all through the JS parser). `-compat`'s `init()`
 *  takes no argument and `@react-three/rapier` hard-codes
 *  `import('@dimforge/rapier3d-compat'); r.init()` against a peer-dep pin, while
 *  the non-compat package has no `init()` at all — so neither swapping packages
 *  nor passing `module_or_path` is available without forking r3r. Instead this
 *  rewrites the one decode site so the glue's own wasm-bindgen loader is handed
 *  the asset URL (it already accepts a URL: fetch + instantiateStreaming).
 *
 *  Safety: the literal must decode to exactly the `.wasm` file shipped in the
 *  package, and the pattern must match exactly once, or the build fails — a
 *  rapier bump that moves either is a build error, never a silent re-inline.
 *  Build only: dev's dependency optimizer and vitest keep the stock package.
 *  Registered for the worker build too (`worker.plugins`); both emit the same
 *  content-hashed file name, so build/assets holds a single copy. */
const RAPIER_COMPAT_ESM = /[\\/]@dimforge[\\/]rapier3d-compat[\\/]rapier\.mjs$/;
const RAPIER_WASM_DECODE = /yield (\w+)\((\w+)\.toByteArray\("([A-Za-z0-9+/=]{100000,})"\)\.buffer\)/g;

function rapierWasmAssetPlugin(): Plugin {
  const wasmFile = path.resolve('node_modules/@dimforge/rapier3d-compat/rapier_wasm3d_bg.wasm');
  return {
    name: 'watershed-rapier-wasm-asset',
    apply: 'build',
    transform(code, id) {
      if (!RAPIER_COMPAT_ESM.test(id.split('?')[0])) return null;
      const sites = [...code.matchAll(RAPIER_WASM_DECODE)];
      if (sites.length !== 1) {
        this.error(
          `watershed-rapier-wasm-asset: expected exactly 1 inlined wasm decode site in ${id}, ` +
            `found ${sites.length}. @dimforge/rapier3d-compat changed shape — re-audit this plugin.`,
        );
      }
      const [site, initFn, , base64] = sites[0];
      const bytes = fs.readFileSync(wasmFile);
      if (!Buffer.from(base64, 'base64').equals(bytes)) {
        this.error(
          'watershed-rapier-wasm-asset: the base64 literal in rapier.mjs does not decode to ' +
            `${wasmFile}. Refusing to ship a wasm the package does not contain.`,
        );
      }
      const ref = this.emitFile({ type: 'asset', name: 'rapier_wasm3d_bg.wasm', source: bytes });
      return {
        code: code.replace(site, `yield ${initFn}(import.meta.ROLLUP_FILE_URL_${ref})`),
        map: null,
      };
    },
  };
}

/** `<link rel="preload" as="fetch" crossorigin>` for the Rapier wasm, so the
 *  download starts with the HTML instead of after the entry chunk has run. The
 *  loader's `fetch(url)` is a same-origin CORS-mode request, which is what
 *  `crossorigin` (anonymous) preloads, so the preload is actually consumed.
 *  `watershed_native.wasm` has its own preload (nativeWasmPreloadPlugin). */
function rapierWasmPreloadPlugin(): Plugin {
  return {
    name: 'watershed-rapier-wasm-preload',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const wasm = Object.keys(ctx.bundle ?? {}).find((f) => /^assets\/rapier_wasm3d_bg-[^/]+\.wasm$/.test(f));
        if (!wasm) throw new Error('watershed-rapier-wasm-preload: no rapier_wasm3d_bg-*.wasm in the bundle');
        return [
          {
            tag: 'link',
            attrs: { rel: 'preload', as: 'fetch', type: 'application/wasm', crossorigin: '', href: `./${wasm}` },
            injectTo: 'head',
          },
        ];
      },
    },
  };
}

/** `<link rel="preload" as="fetch" crossorigin>` for watershed_native.wasm
 *  (#554 B.4), so its download starts with the HTML too. Its consumer is the sim
 *  worker, and a worker's fetch is not matched against the document's preload
 *  list — preloading alone was a second download (#467). So the entry consumes
 *  the preload with one main-thread fetch of the same URL
 *  (`startNativeWasmPrefetch`, wasmLoader.ts) and the bytes are transferred to
 *  the worker in INIT. The href must be the URL `resolvePublicAsset` builds:
 *  the page-relative public/ path plus the pair stamp as `?v=`, read from the
 *  committed wasmArtifactStamp.ts that build.sh writes. */
function nativeWasmPreloadPlugin(): Plugin {
  return {
    name: 'watershed-native-wasm-preload',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler() {
        const stampSource = fs.readFileSync(path.resolve('src/systems/water/wasmArtifactStamp.ts'), 'utf8');
        const stamp = /WASM_ARTIFACT_STAMP\s*=\s*'([0-9a-f]+)'/.exec(stampSource)?.[1];
        if (!stamp) throw new Error('watershed-native-wasm-preload: no WASM_ARTIFACT_STAMP in wasmArtifactStamp.ts');
        return [
          {
            tag: 'link',
            attrs: {
              rel: 'preload',
              as: 'fetch',
              type: 'application/wasm',
              crossorigin: '',
              href: `./watershed_native.wasm?v=${stamp}`,
            },
            injectTo: 'head',
          },
        ];
      },
    },
  };
}

/** The drei modules gameplay mounts (see `manualChunks`). A drei import outside
 *  this list goes wherever its importer's chunk is — so a new gameplay use of
 *  another drei component belongs here, or it lands in the entry. */
const DREI_GAMEPLAY_MODULES = [
  'core/Instances', // Instances / Instance (NonEmptyInstances, Environment/*)
  'web/Html', // LODManager, ExperienceUI, LevelLoader, PhysicsDebugOverlay
  'core/Progress', // useProgress (Loader, useRendererBoot, ShaderWarmup)
  'web/KeyboardControls', // KeyboardControls / useKeyboardControls
  'core/Sky', // EnhancedSky
  'core/PointerLockControls', // InnerExperience
].map((m) => `@react-three/drei/${m}.js`);

/** The web app manifest (#597 E.2). Relative `id` / `start_url` / `scope`: the build is
 *  served from a directory (…/watershed/), like everything else here (`base: './'`). */
const WEB_MANIFEST: Partial<ManifestOptions> = {
  id: './',
  name: 'Watershed',
  short_name: 'Watershed',
  description: 'A first-person downhill run down a river canyon, from alpine source to valley delta.',
  lang: 'en',
  start_url: './',
  scope: './',
  display: 'fullscreen',
  display_override: ['fullscreen', 'standalone'],
  orientation: 'landscape',
  background_color: '#0a1218',
  theme_color: '#0a1218',
  categories: ['games'],
  icons: [
    { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};

/** The service worker and the manifest (#597 E.2). `injectManifest`: our own worker,
 *  src/platform/sw.ts, built to build/sw.js with the precache list scripts/precache-plan.mjs
 *  computes (what a default player can reach: the boot path and its lazy chunks, not the
 *  opt-in GPU backends). Registration is ours too (`injectRegister: false`): a lazy chunk
 *  at idle (src/platform/startPlatform.ts). An update waits for the player (`prompt`). No
 *  COOP/COEP anywhere — nothing here needs cross-origin isolation. Vitest merges this config:
 *  there the plugin is off. */
function pwaPlugins(): Plugin[] {
  return VitePWA({
    disable: Boolean(process.env.VITEST),
    strategies: 'injectManifest',
    srcDir: 'src/platform',
    filename: 'sw.ts',
    registerType: 'prompt',
    injectRegister: false,
    manifestFilename: 'manifest.webmanifest',
    includeManifestIcons: false, // the precache globs name the icons
    manifest: WEB_MANIFEST,
    injectManifest: {
      globPatterns: PRECACHE_GLOBS,
      // vendor-three (1.2 MB) and Rapier's wasm (1.6 MB) are boot assets.
      maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      manifestTransforms: [precacheTransform(path.resolve('build'))],
      rollupFormat: 'iife',
      sourcemap: false,
    },
    devOptions: { enabled: false },
  }) as Plugin[];
}

/** `pnpm build:analyze` (= `ANALYZE=1 vite build`): a treemap + raw module graph of the
 *  production bundle under build-analyze/ (outside build/, so the manifest guard and the
 *  deploy zip never see it). Dev-only: the import is lazy, so a normal build and Vitest
 *  (which merges this config) never load it. */
const analyzePlugins: Plugin[] = [];
if (process.env.ANALYZE === '1') {
  const { visualizer } = await import('rollup-plugin-visualizer');
  analyzePlugins.push(
    visualizer({ filename: 'build-analyze/stats.html', template: 'treemap', gzipSize: true, title: 'Watershed bundle' }) as Plugin,
    visualizer({ filename: 'build-analyze/stats.json', template: 'raw-data', gzipSize: true }) as Plugin,
  );
}

export default defineConfig({
  define: {
    __WATERSHED_ASSET_BASE__: JSON.stringify('./'),
    __WATERSHED_BUILD_IDENTITY__: JSON.stringify(BUILD_IDENTITY),
  },
  plugins: [
    react(),
    buildIdentityPlugin(BUILD_IDENTITY),
    sourcemapsOutOfBuildPlugin(),
    devIsolationOptInPlugin(),
    rapierWasmAssetPlugin(),
    rapierWasmPreloadPlugin(),
    nativeWasmPreloadPlugin(),
    ...pwaPlugins(),
    ...analyzePlugins,
  ],
  resolve: {
    // Prevent duplicate Three.js when three/webgpu is lazy-loaded in a separate chunk.
    dedupe: ['three'],
  },
  server: {
    port: 3000,
  },
  // No COOP/COEP on `vite preview` (#502 E): production (public/.htaccess)
  // sends neither, nothing in src/ uses SharedArrayBuffer / Atomics /
  // crossOriginIsolated, and an isolated preview made visual smoke run in a
  // different environment from players' (COEP blocking, performance.now()
  // resolution). verify_deploy.mjs checks preview and live send the same.
  preview: {
    port: 4173,
  },
  // Treat .wasm files as assets so Vite copies them to the output directory.
  assetsInclude: ['**/*.wasm'],
  base: './',
  // Both workers are `new Worker(new URL(..), { type: 'module' })`; iife (the
  // default) cannot code-split, es matches what the browser is told to load.
  worker: {
    format: 'es',
    plugins: () => [rapierWasmAssetPlugin()],
  },
  build: {
    outDir: 'build',
    // Explicit floor instead of Vite 7's moving "baseline-widely-available"
    // default (~Chrome 107). es2022 = Chrome 94+, under the WebGL2 path's needs.
    target: 'es2022',
    sourcemap: 'hidden',
    chunkSizeWarningLimit: CHUNK_BUDGET_KB,
    rollupOptions: {
      output: {
        manualChunks: {
          // drei by module, not as a package (#466 audit D): naming the package
          // put every drei component any chunk imports — and its dependency
          // closure (three-stdlib controls, stats.js) — on the boot path. The
          // list is what the game itself mounts; the River Workshop's Grid and the
          // debug Stats land in their own lazy chunks. (A drei component that
          // imports the three-stdlib barrel — OrbitControls, Line, TransformControls —
          // is filed here with PointerLockControls' barrel: the Workshop uses
          // three's JSM addons instead, src/workshop/viewportPrimitives.tsx.)
          'vendor-three': ['three', '@react-three/fiber', ...DREI_GAMEPLAY_MODULES],
          'vendor-rapier': ['@dimforge/rapier3d-compat', '@react-three/rapier'],
        },
      },
    },
  },
});
