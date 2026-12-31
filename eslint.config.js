/**
 * ESLint flat config.
 *
 * This project shipped for months with "run the linter" in its tooling prompts
 * and no `lint` script behind it — every one of those steps was a silent no-op.
 * This config is the answer to that: `pnpm lint` is real, it is green, and CI
 * can gate on it.
 *
 * The rule set is deliberately narrow. A large existing codebase cannot absorb
 * a full recommended set in one pass without either a mechanical rewrite or a
 * wall of inline disables, and both make the linter something people route
 * around. So: keep every rule that catches a *bug*, turn off the ones that only
 * express a style preference this codebase has already made, and write down why
 * — an unexplained `off` is how a rule set rots.
 *
 * Tightening any of these is welcome as its own PR, with the fixes in it.
 */
import { readFileSync } from 'node:fs';
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import r3f from '@react-three/eslint-plugin';

/**
 * Game event names, read from the one typed bus (#503 C) so this rule and
 * `GameEventMap` cannot drift. `weather-update` is the retired event that
 * became the store's `weather` field.
 */
const GAME_EVENT_NAMES = [
  ...readFileSync(new URL('./src/systems/events/GameEvents.ts', import.meta.url), 'utf8')
    .match(/export interface GameEventMap \{([\s\S]*?)\n\}/)[1]
    .matchAll(/^\s+'?([\w-]+)'?:/gm),
].map((m) => m[1]).concat('weather-update');

/** Game events and the query string have one owner each (see the block that uses these). */
const OWNED_GLOBALS = [
  {
    selector: "CallExpression[callee.object.name='window'][callee.property.name='dispatchEvent']",
    message: 'Emit game events with gameEvents.emit (src/systems/events/GameEvents.ts), not window.dispatchEvent.',
  },
  {
    selector: `CallExpression[callee.property.name=/^(add|remove)EventListener$/][arguments.0.value=/^(${GAME_EVENT_NAMES.join('|')})$/]`,
    message: 'Listen to game events with gameEvents.on (src/systems/events/GameEvents.ts), not addEventListener.',
  },
  {
    selector: "MemberExpression[property.name='search'][object.name='location'], MemberExpression[property.name='search'][object.property.name='location']",
    message: 'Read the query string through src/config/queryFlags.ts (queryFlags / queryParam / currentSearch).',
  },
];

/**
 * Saved data has one owner (#597 E.1): src/systems/persistence/store.ts, which reads
 * IndexedDB once at boot and migrated every key out of `localStorage`. A module that
 * reads `localStorage` itself would see the pre-migration copy. Matches
 * `window.localStorage`, `globalThis.localStorage`, `localStorage.x` and `typeof localStorage`.
 */
const STORAGE_OWNER = {
  selector: [
    "MemberExpression[property.name='localStorage']",
    "MemberExpression[object.name='localStorage']",
    "UnaryExpression[operator='typeof'][argument.name='localStorage']",
  ].join(', '),
  message: 'Save through src/systems/persistence/store.ts (storeGet / storeSet / storeRemove with a STORE_KEYS key), not localStorage.',
};
OWNED_GLOBALS.push(STORAGE_OWNER);

/**
 * `v === 'raft' ? 'raft' : 'runner'` silently turns a third vehicle into a runner
 * (#656 D.2). `VehicleKind` is already the value: pass it on, parse it with
 * `isVehicleKind`, or switch on it with `assertNever`.
 */
OWNED_GLOBALS.push({
  selector: "ConditionalExpression[test.right.value=/^(runner|raft)$/][consequent.value=/^(runner|raft)$/]",
  message: 'Do not map one vehicle kind onto another with a ternary: use the value, isVehicleKind, or an exhaustive switch (src/vehicles/vehicleKind.ts).',
});
const OWNED_GLOBALS_BUT_STORAGE = OWNED_GLOBALS.filter((rule) => rule !== STORAGE_OWNER);

/**
 * `window.__*` is the harness's (#535 C): production code leaves diagnostics in
 * src/debug/debugTaps.ts and src/harness/debugApi.ts publishes them as the one typed
 * `window.__watershed` object. Matches `window.__x`, `globalThis.__x` and `(window as T).__x`.
 */
/**
 * #623 C: three's private / unstable renderer surface is reached from one module,
 * src/rendering/threeInternals.ts, whose test pins three's version and every
 * member it reads. Everywhere else in src/ these are errors: a three bump then
 * breaks one named test instead of drawing a black frame.
 */
const THREE_INTERNALS_MESSAGE =
  "three's private / unstable renderer surface goes through src/rendering/threeInternals.ts (#623 C; bump procedure: docs/reference/RENDERER.md).";
const THREE_INTERNALS = [
  { selector: "MemberExpression[property.name=/^_(nodes|pipelines|objects|attributes|bindings|destroyBindings|release(Pipeline|Program)|onChangeCallback)$/]", message: THREE_INTERNALS_MESSAGE },
  {
    selector: "MemberExpression[object.property.name='backend'][property.name=/^(state|device|isWebGPUBackend)$/]",
    message: THREE_INTERNALS_MESSAGE,
  },
  {
    selector: "MemberExpression[object.name='backend'][property.name=/^(state|device|isWebGPUBackend)$/]",
    message: THREE_INTERNALS_MESSAGE,
  },
  { selector: "MemberExpression[object.name=/^(renderer|gl|nodeRenderer)$/][property.name=/^_/]", message: THREE_INTERNALS_MESSAGE },
  { selector: "MemberExpression[object.property.name=/^(renderer|gl)$/][property.name=/^_/]", message: THREE_INTERNALS_MESSAGE },
];

const HARNESS_ONLY_GLOBALS = {
  selector: [
    "MemberExpression[object.name=/^(window|globalThis|self)$/][property.name=/^__/]",
    "MemberExpression[object.type='TSAsExpression'][object.expression.name=/^(window|globalThis|self)$/][property.name=/^__/]",
  ].join(', '),
  message: 'window.__* belongs to src/harness/ — set a tap in src/debug/debugTaps.ts; harness/debugApi.ts publishes it as window.__watershed.',
};

/**
 * Player-visible text goes through `t()` (#566): JSX text, a string or template
 * literal in `aria-label` / `title` / `placeholder` / `alt`, and a string literal
 * in a JSX expression (directly, or as a ternary / `&&` / `??` arm of a child), when it holds a word (two letters in a row). Symbols and
 * digits alone (`×`, `→`, `°`, `—`) are not words; units go through src/i18n/format.ts.
 * The rule cannot see strings in constant maps or `.ts` modules: those return keys.
 */
const UI_TEXT_ATTRS = 'aria-label|aria-description|title|placeholder|alt';
const UI_LITERAL_MESSAGE = 'Player-visible text goes through t() / useT() (src/i18n/): add the English to src/i18n/en/*.ts.';
const UI_LITERALS = [
  { selector: 'JSXText[value=/[A-Za-z]{2,}/]', message: UI_LITERAL_MESSAGE },
  {
    selector: `JSXAttribute[name.name=/^(${UI_TEXT_ATTRS})$/] > Literal[value=/[A-Za-z]{2,}/]`,
    message: UI_LITERAL_MESSAGE,
  },
  {
    selector: `JSXAttribute[name.name=/^(${UI_TEXT_ATTRS})$/] > JSXExpressionContainer > TemplateLiteral:has(TemplateElement[value.raw=/[A-Za-z]{2,}/])`,
    message: UI_LITERAL_MESSAGE,
  },
  { selector: 'JSXExpressionContainer > Literal[value=/[A-Za-z]{2,}/]', message: UI_LITERAL_MESSAGE },
  // `{on ? 'On' : 'Off'}` / `{label ?? 'None'}` as an element's child (not an attribute,
  // so a `className={x ? 'active' : ''}` stays legal).
  {
    selector:
      ':matches(JSXElement, JSXFragment) > JSXExpressionContainer > :matches(ConditionalExpression, LogicalExpression) > Literal[value=/[A-Za-z]{2,}/]',
    message: UI_LITERAL_MESSAGE,
  },
];

/**
 * Developer overlays stay English (out of scope for #566): debug panels, the F3
 * readout, the audio / SWE diagnostics, the vehicle tuner and the WASM test rig.
 */
const DEV_OVERLAYS = [
  'src/components/DebugPanel.tsx',
  'src/components/debugPanel/**',
  'src/components/SWEBedDebugOverlay.tsx',
  'src/components/AudioDiagnosticsOverlay.tsx',
  'src/components/MovementReadout.tsx',
  'src/components/MovementReadoutPanel.tsx',
  'src/components/TraceRecordButton.tsx',
  'src/components/PhysicsDebugOverlay.tsx',
  'src/components/VehicleTuner.tsx',
  'src/components/WasmWaterForceTest.tsx',
];

export default tseslint.config(
  {
    ignores: [
      'build/**',
      'node_modules/**',
      'emscripten/**',
      // Repo-local pinned toolchain (scripts/emsdk-pinned.sh), git-ignored.
      'emsdk/**',
      'public/**',
      'verification/output/**',
      'coverage/**',
      'docs/**',
      // Generated verifier bundles (pnpm league:build), git-ignored.
      'server/builds/**',
      // Local agent / editor worktrees (git-ignored checkouts of this repo).
      '.claude/**',
      // Generated by scripts/compile-validators.mjs (ajv standalone; pinned by validators.drift.test.ts).
      'src/formats/*.validate.ts',
    ],
  },

  // ---------------------------------------------------------------------------
  // Application + test sources
  // ---------------------------------------------------------------------------
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    plugins: { 'react-hooks': reactHooks, '@react-three': r3f },
    languageOptions: {
      globals: { ...globals.browser, ...globals.es2022 },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      // TypeScript itself resolves identifiers; `no-undef` in a TS file only
      // produces false positives for types and ambient globals.
      'no-undef': 'off',

      // --- kept, because they catch real defects ---------------------------
      // Hook order and stale-closure bugs are the single most common React
      // failure mode in this codebase's frame-driven components.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // --- warnings: a real backlog, not a style opinion --------------------
      // R3F's allocation rules are the right rules — `new`/`.clone()` inside a
      // useFrame body is a per-frame GC hazard in a 60 FPS game. The ~110 sites
      // that predated the rule are gone (hoisted scratch objects, #521 D / F),
      // and the sim directories make them errors (below). Elsewhere they stay
      // warnings, held at zero by CI's `--max-warnings 0` (#554 E).
      ...Object.fromEntries(
        Object.keys(r3f.configs.recommended.rules).map((rule) => [rule, 'warn']),
      ),
      // Flags defensive initialisers that are overwritten on every path
      // (`let x = fallback` before a switch that always assigns). Mostly noise
      // against this codebase's style — but it also found a genuine dead
      // fallback in AudioSystem.getFootstepSound, so it stays visible.
      'no-useless-assignment': 'warn',
      'no-constant-binary-expression': 'warn',

      // `any` is a warning, so CI's `--max-warnings 0` fails on it (#535 A, #554 E). The
      // places it is load-bearing — Rapier's compat surface, the WASM glue, three's
      // renderer internals — turn it off in the scoped block below; tests turn it off
      // too (mocks and partial fakes).
      '@typescript-eslint/no-explicit-any': 'warn',

      // --- turned off, with the reason -------------------------------------
      // Empty catch blocks are a deliberate pattern in the storage/probe paths
      // ("best effort, degrade quietly"), and each one carries a comment.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // TS's own checker already reports unused locals where it matters, and
      // the leading-underscore convention is used throughout for intentional
      // ones (`_exhaustive`, unused effect args).
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      // Namespaces appear only in ambient R3F/three module augmentation.
      '@typescript-eslint/no-namespace': 'off',
      // `!` is used against three/Rapier APIs that are non-null by construction
      // but typed optional.
      '@typescript-eslint/no-non-null-assertion': 'off',
      // `require` shows up in vi.mock factories, where ESM imports are hoisted
      // out from under the mock.
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  // Where `any` is the honest type: Rapier's compat types (physics/), the
  // Emscripten module glue (systems/water/wasm*.ts) and three's renderer
  // internals (rendering/). Tests: mocks and partial fakes.
  {
    files: [
      'src/physics/**/*.{ts,tsx}',
      'src/systems/water/wasm*.ts',
      'src/rendering/**/*.{ts,tsx}',
      '**/*.{test,spec}.{ts,tsx}',
      'src/**/__tests__/**',
      'src/**/__mocks__/**',
      'src/testing/**',
      'src/setupTests.ts',
    ],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },

  // Type-aware rules (#521 F), on the app sources only: a promise nobody
  // awaits or catches (the async loaders, the worker proxies, the audio
  // unlock) fails silently in a game loop, and an async function handed to a
  // void callback (an event handler, useEffect) drops its rejection.
  // `projectService` reads tsconfig.json; tests are outside it and outside this block, and so is
  // the Node-only campaign harness (src/sim/headless, typechecked by tsconfig.test.json) with the
  // Verify river worker that runs it (#611 B, typechecked there too).
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/**/*.{test,spec}.{ts,tsx}',
      'src/**/__tests__/**',
      'src/**/__mocks__/**',
      'src/testing/**',
      'src/sim/headless/**',
      'src/workshop/verify/verifyRiver.worker.ts',
      'src/setupTests.ts',
    ],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
    },
  },

  // Game events go through `gameEvents` (src/systems/events/GameEvents.ts), not
  // `window` — typed payloads, one map of who sends what, no orphan events.
  // The query string goes through src/config/queryFlags.ts (#521 E): one parse,
  // one grammar for boolean flags (`1` | `true`), one writer.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/**/*.{test,spec}.{ts,tsx}',
      'src/systems/events/GameEvents.ts',
      'src/config/queryFlags.ts',
      'src/harness/**',
    ],
    rules: {
      'no-restricted-syntax': ['error', ...OWNED_GLOBALS, HARNESS_ONLY_GLOBALS, ...THREE_INTERNALS],
    },
  },
  // The adapter itself (#623 C): the same list without THREE_INTERNALS.
  {
    files: ['src/rendering/threeInternals.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...OWNED_GLOBALS, HARNESS_ONLY_GLOBALS],
    },
  },
  {
    files: ['src/harness/**/*.{ts,tsx}'],
    ignores: ['src/**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', ...OWNED_GLOBALS, ...THREE_INTERNALS],
    },
  },
  // The device store itself is the one module that may touch localStorage.
  {
    files: ['src/systems/persistence/store.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...OWNED_GLOBALS_BUT_STORAGE, HARNESS_ONLY_GLOBALS, ...THREE_INTERNALS],
    },
  },

  // Player-visible text (#566): no English literal in components/ or ui/. This
  // block repeats the owned-globals entries because a later no-restricted-syntax
  // replaces an earlier one's list instead of adding to it.
  {
    files: ['src/components/**/*.{ts,tsx}', 'src/ui/**/*.{ts,tsx}', 'src/race/**/*.{ts,tsx}'],
    ignores: ['src/**/*.{test,spec}.{ts,tsx}', 'src/**/__tests__/**', ...DEV_OVERLAYS],
    rules: {
      'no-restricted-syntax': ['error', ...OWNED_GLOBALS, HARNESS_ONLY_GLOBALS, ...UI_LITERALS, ...THREE_INTERNALS],
    },
  },

  // Sim time (#518 B). Gameplay runs on the frame delta / R3F's clock, never the
  // wall clock: a scripted run, a replay or a ghost must give the same splits
  // on a laptop, on CI and on a box under load. The input smoke used to find
  // these a week after the merge; this rule finds them at the keyboard.
  // Wall-clock reads that are not sim state go through src/utils/wallClock.ts
  // (metadata stamps, telemetry). The allowlist below is the rest, each with
  // its reason; adding to it needs one too. `src/sim/**` includes the headless
  // campaign harness (src/sim/headless, #556 B): a campaign run is as
  // wall-clock-free as the page's.
  {
    files: [
      'src/systems/**/*.{ts,tsx}',
      'src/vehicles/**/*.{ts,tsx}',
      'src/physics/**/*.{ts,tsx}',
      'src/sim/**/*.{ts,tsx}',
      'src/components/Obstacles/**/*.{ts,tsx}',
    ],
    ignores: [
      'src/**/*.{test,spec}.{ts,tsx}',
      'src/**/__tests__/**',
      'src/**/__mocks__/**',
      // Storage: debounced save writes and the IndexedDB boot timeout (I/O pacing, not sim state).
      'src/systems/persistence/**',
      // Audio: fades and idle preload scheduling are presentation. (AudioSystem.ts
      // itself is the facade now and reads no clock.)
      'src/systems/audio/ambientBed.ts',
      'src/systems/audio/sfxVoices.ts',
      'src/systems/audio/soundLibrary.ts',
      // Render-quality telemetry: frame-time sampling for adaptive LOD, which
      // is off on a scripted / replay page (LODManager: isScriptedInputMode).
      'src/systems/lod/LODManager.tsx',
      // Loader: the native-module init timeout.
      'src/systems/water/wasmLoader.ts',
      // Diagnostic: the dev-only WGSL ↔ WASM parity page waits on GPU readback.
      'src/systems/water/sweParityScroll.ts',
    ],
    rules: {
      // Zero steady-state allocation on the sim / frame path (#521 D): a `new`
      // or `.clone()` inside useFrame is an error here, not a warning.
      '@react-three/no-new-in-loop': 'error',
      '@react-three/no-clone-in-loop': 'error',
      'no-restricted-globals': [
        'error',
        ...['setTimeout', 'setInterval', 'requestAnimationFrame'].map((name) => ({
          name,
          message: `${name} paces gameplay by wall time. Count sim seconds from the frame delta (useFrame / update(dt)) instead.`,
        })),
      ],
      'no-restricted-properties': [
        'error',
        ...['window', 'globalThis', 'self'].flatMap((object) =>
          ['setTimeout', 'setInterval', 'requestAnimationFrame'].map((property) => ({
            object,
            property,
            message: `${object}.${property} paces gameplay by wall time. Count sim seconds from the frame delta instead.`,
          })),
        ),
        {
          object: 'performance',
          property: 'now',
          message: 'Sim code runs on sim time (frame delta / R3F clock). Telemetry: telemetryNowMs() from src/utils/wallClock.ts.',
        },
        {
          object: 'Date',
          property: 'now',
          message: 'Sim code runs on sim time (frame delta / R3F clock). Metadata stamps: wallClockEpochMs() from src/utils/wallClock.ts.',
        },
      ],
    },
  },

  // Vitest globals (`describe`/`it`/`expect`/`vi`) — `globals: true` in the
  // vitest config, so there are no imports for the linter to see.
  {
    files: ['**/*.{test,spec}.{js,mjs,ts,tsx}', 'src/setupTests.ts'],
    languageOptions: {
      globals: {
        describe: 'readonly',
        it: 'readonly',
        test: 'readonly',
        expect: 'readonly',
        vi: 'readonly',
        beforeAll: 'readonly',
        beforeEach: 'readonly',
        afterAll: 'readonly',
        afterEach: 'readonly',
      },
    },
  },

  // ---------------------------------------------------------------------------
  // Node-side tooling: build scripts, the visual-smoke harness, config files
  // ---------------------------------------------------------------------------
  {
    files: ['scripts/**/*.mjs', 'server/scripts/**/*.mjs', 'verification/**/*.{mjs,cjs}', '*.config.{js,ts}', '*.config.mjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      // Node *and* browser: the puppeteer harnesses run half their code inside
      // `page.evaluate()`, where `window` and `document` are the real globals.
      globals: { ...globals.node, ...globals.browser },
      sourceType: 'module',
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-useless-assignment': 'warn',
    },
  },
);
