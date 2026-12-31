/// <reference types="vite/client" />
/// <reference types="@webgpu/types" />
/// <reference types="vite-plugin-pwa/vanillajs" />

/** scripts/rapierWasmPlugin.ts: instantiate Rapier's wasm and hand it to the package's glue. */
declare module 'virtual:rapier-wasm' {
  export function initRapierWasm(): Promise<void>;
}

interface ImportMetaEnv {
  /** The Ghost League service's base URL, or '' (scripts/league-url.mjs). Read it through src/config/league.ts. */
  readonly VITE_LEAGUE_URL: string;
}

interface Window {
  // Diagnostics: one `window.__watershed` object, declared and installed by src/harness/debugApi.ts.
  __watershedScreenshot?: {
    teleportToZ: (z: number, y?: number) => boolean;
    teleportToSegment: (segmentIndex: number) => boolean;
    getSpawnPoints: () => Record<number, { x: number; y: number; z: number }>;
    /** Generate the next treadmill segment now (verification/spawn_profile.mjs). */
    advanceTreadmill: () => boolean;
    /** Write the settings quality preset, as the adaptive ladder does (verification/quality_drop_trace.mjs). */
    setQuality: (quality: 'low' | 'medium' | 'high' | 'ultra') => void;
    /** Frames a changed anti-aliasing tier is held for before it commits; null = the game's own hold. */
    setAaTierHold: (frames: number | null) => void;
    /** Set the adaptive render scale for render-scale verification. */
    setRenderScale: (scale: number) => void;
    /** Read the actual stored scale during a scripted sweep. */
    getRenderScale: () => number;
    /** `?input=script:` only: advance n sim frames, render the last (verification/input_script_smoke.mjs). */
    stepScripted: (n: number) => number;
    /** True once the scripted source is loaded and the run is live. */
    isScriptedReady: () => boolean;
    /** Whether React has mounted every segment the steps so far appended. */
    isTreadmillSettled: () => boolean;
    /** isScriptedReady's parts, for a harness to say which one never arrived. */
    getScriptedReadiness: () => {
      scripted: boolean;
      live: boolean;
      swe: 'pending' | 'ready' | 'off';
      sweActive: boolean;
      /** The run map's hazards can step (none authored, or the lazy runtime has loaded). */
      hazards: boolean;
      lessons: boolean;
      /** The `.wsrun` recorder is installed (#642 A): frame 0 waits for it. */
      recorder: boolean;
    };
    /** Checkpoint splits recorded so far this run (SplitRecorder). */
    getSplits: () => Array<{ segmentIndex: number; tMs: number; speed: number }>;
    /** SWE state checksum at each split, aligned with getSplits() (null where SWE was off). */
    getSplitChecksums: () => Array<string | null>;
    /** The run's hazard log so far (hazardLog.ts): each phase change and hit on the ghost clock. */
    /** Trestle planks broken this run (#657 E: the scripted lumber route has to break one). */
    getPlanksBroken: () => Array<{ segmentIndex: number; plankIndex: number; tMs: number }>;
    /** A taught run's lessons (systems/lessons); null on a run with none. */
    getLessonTally: () => { total: number; skipped: number; learned: boolean } | null;
    getHazardLog: () => Array<{ hazardId: string; event: string; tMs: number }>;
    /** The run's vehicle-mode transitions so far (#624 C): capsize, swim, reboard, portage, on the step clock. */
    getVehicleEvents: () => Array<{ step: number; mode: string }>;
    /** The page's own run, one hash per state slot (sim/core/runDigest.ts): an editing session must not move it (#658 A). */
    getRunDigest: () => Record<string, string>;
    /** This run so far as a `.wsghost` JSON string (`?replay=`-able), or null before the first sample. */
    getGhostFile: () => string | null;
    /**
     * This run as a `.wsrun` (#642 A): every sim step's input, for `pnpm campaign --verify`; null when
     * the page did not record (a real-time run). `commitEvery`: the steps per `stepScripted` call (60).
     */
    getRunRecord: (commitEvery?: number) => string | null;
    /** Runner pose / speed / segment plus the script and hub clocks. */
    getScriptedTelemetry: () => {
      pos: { x: number; y: number; z: number } | null;
      speed: number;
      segmentIndex: number;
      isWipeout: boolean;
      score: number;
      /** Vertical OOB envelope of the segment frame under the runner. */
      envelope: { segmentIndex: number | null; yMin: number; yMax: number } | null;
      simTimeSec: number;
      ghostElapsedMs: number;
      hubTickMeanMs: number;
      hubTicks: number;
      /** The hub's merged frame as of the last tick (#486 C smoke: which device, how hard). */
      input: { source: string; moveX: number; moveY: number; lookDX: number; lookDY: number; buttons: number; frameIdx: number };
    };
  };
  gpuComputeAvailable?: boolean;
  gpuComputeReason?: string | null;
  gpuComputeDiagnostics?: {
    vendor: string;
    architecture: string;
    device: string;
    description: string;
    features: string[];
    limits: {
      maxTextureDimension2D: number;
      maxComputeWorkgroupSizeX: number;
      maxComputeWorkgroupSizeY: number;
      maxComputeInvocationsPerWorkgroup: number;
      maxStorageBufferBindingSize: number;
    };
  } | null;
  gpuChoreBackend?: string | null;
  gpuChoreReason?: string | null;
}
