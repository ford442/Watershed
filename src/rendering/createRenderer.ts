import * as THREE from 'three';
import type { RendererPreference } from './types';
import { applyRendererContextOptions } from './applyRendererContextOptions';
import {
  toContextAttributes,
  type RendererContextOptions,
} from './deriveRendererContextOptions';
import {
  getSessionMaterialBackend,
  hasSceneResolvedTsl,
  pinSessionMaterialBackend,
  requestedMaterialBackend,
  type MaterialBackend,
} from './materialBackend';
import { isGlslBootReason, recordGlslBoot } from './glslEscapeHatch';
import { decideRendererApi, reversedDepthFor, type RendererApiDecision } from './rendererApi';
import type { BootFailureReason } from './bootCrashGuard';
import { updateRendererDiagnostics } from './rendererState';
import { loadNodeMaterials } from '../materials/nodeMaterials';
import { loadNodePost } from '../components/postProcessing/nodePostLoader';
import { bridgeCoreNodeClasses, type NodeClassExports } from './nodeLibraryBridge';
import { extractRendererGpuDevice, registerSessionGpuDevice } from './gpuChores/device';
import { canEnableNativeWebgpu } from './nativeWebgpuGate';
import { GL_CONTEXT_NAME, webGLContextAttributesFor } from './contextAttributes';

export interface GameRendererOptions {
  preference: RendererPreference;
  antialias?: boolean;
  powerPreference?: WebGLPowerPreference;
  /** Quality-derived tone mapping, color space, and shadow configuration. */
  contextOptions?: RendererContextOptions;
  /**
   * Material implementation the scene will build (#256 path A). `tsl` (default
   * since #609) builds `WebGPURenderer`; `glsl` — the one-release escape hatch,
   * and the Workshop's drei `Grid` — keeps the classic WebGLRenderer.
   */
  materialBackend?: MaterialBackend;
  /**
   * `game` (default) is the run's Canvas: its GLSL boots are counted
   * (`glslEscapeHatch.ts`). `tool` is an authoring Canvas that asks for GLSL on
   * purpose (the Workshop) and is not a use of the escape hatch.
   */
  surface?: 'game' | 'tool';
  /** How the previous boot of this tab failed (`bootCrashGuard`): `auto` keeps WebGL2 after one. */
  previousBootFailure?: BootFailureReason | null;
  /** Capture run (`?screenshot=1`): `auto` keeps the WebGL2 backend the baselines were taken on. */
  captureMode?: boolean;
}

/**
 * What the Canvas gets. `THREE.WebGLRenderer` on the default path; the node
 * renderer (WebGPURenderer, WebGL2 backend unless WebGPU is also requested)
 * when TSL materials are active.
 */
export type GameRenderer = THREE.WebGLRenderer;

/**
 * The node renderer failed after a material host had already resolved `tsl`:
 * those NodeMaterials cannot run on the WebGLRenderer the fallback would hand
 * back. The session is pinned to glsl by the time this is thrown, so the
 * caller remounts the Canvas and the next attempt comes up GLSL throughout.
 */
export class MaterialBackendFallbackError extends Error {
  constructor() {
    super('[Renderer] Node renderer failed after TSL materials were built — remount with GLSL.');
    this.name = 'MaterialBackendFallbackError';
  }
}

/**
 * Creates the Three.js renderer for the game Canvas.
 *
 * @invariant One creation path on the default boot (#609): `WebGPURenderer`
 *   with node materials, on native WebGPU when `decideRendererApi` says so and
 *   on its WebGL2 backend otherwise. On WebGL2 the context is created here from
 *   the attribute object the boot probe tested, and handed to the renderer;
 *   native WebGPU gets explicit parameters (`nativeWebGPURendererParameters`),
 *   plus reversed-Z (`reversedDepthFor`).
 *
 *   Fallback ladder, each step only when the one above cannot start:
 *     native WebGPU → WebGPURenderer on WebGL2 → THREE.WebGLRenderer + GLSL.
 *   The last rung pins the session to glsl before any material host resolves,
 *   and is counted (`glslEscapeHatch.ts`) like `?material=glsl`.
 *
 *   `materialBackend: 'glsl'` (the escape hatch, the Workshop) returns
 *   THREE.WebGLRenderer, whatever the renderer preference: GLSL materials crash
 *   inside WebGPURenderer's node pipeline (PRs #252 and #253).
 *
 *   See docs/reference/RENDERER_CONTRACT.md before changing the return type or
 *   fallback logic.
 */
export async function createGameRenderer(
  canvasProps: THREE.WebGLRendererParameters,
  options: GameRendererOptions
): Promise<GameRenderer> {
  const {
    preference,
    antialias = true,
    powerPreference = 'high-performance',
    contextOptions,
    surface = 'game',
  } = options;
  // A session already pinned to glsl by an earlier fallback does not retry the
  // node renderer on a remount (context loss, epoch bump).
  const materialBackend = getSessionMaterialBackend()?.backend ?? options.materialBackend ?? 'tsl';

  // Quality-derived context attributes (alpha/depth/stencil/caveat/…) when the
  // caller passed a contract; otherwise just the two legacy knobs. These are
  // creation-time only — see `applyRendererQualityUpdate` for what changes live.
  const contextAttributes = contextOptions
    ? toContextAttributes(contextOptions)
    : { antialias, powerPreference };

  const webglParameters: THREE.WebGLRendererParameters = {
    ...canvasProps,
    ...contextAttributes,
    // three's HDR output (r185 `WebGLOutput`): the GLSL post chain is a
    // `renderer.setEffects` list over this buffer, and three applies the one
    // tone map + sRGB encode in its final blit (#534 E). With no effects
    // installed, a canvas render still goes through it (scene → HalfFloat
    // target → graded blit), so the editor and the no-post fallback grade the
    // same way. Ignored on the node renderers.
    outputBufferType: THREE.HalfFloatType,
  };

  const countGlslBoot = (reason: string) => {
    if (surface === 'game' && isGlslBootReason(reason)) recordGlslBoot(reason);
  };

  // `context`: a WebGL2 context already created on this canvas with exactly
  // these parameters (the TSL path below). Reused rather than asking again.
  const createWebGLRenderer = (context?: WebGL2RenderingContext) => {
    const renderer = new THREE.WebGLRenderer(
      context ? { ...webglParameters, context } : webglParameters
    );
    // Handed a context, THREE takes `alpha` from it (always true) instead of
    // our `alpha: false`, and WebGLBackground would clear transparent. Pin the
    // opaque clear our parameters asked for.
    if (context) renderer.setClearAlpha(1);
    if (contextOptions) {
      applyRendererContextOptions(renderer, contextOptions);
    }
    registerSessionGpuDevice(null);
    // The Workshop's tool Canvas mounts over a running game: leave the game's
    // diagnostics (backend, API reason) as they are.
    if (surface === 'game') updateRendererDiagnostics({ materialBackend: 'glsl', rendererApiReason: null });
    return renderer;
  };

  if (materialBackend === 'tsl') {
    const fallBackToGlsl = (context?: WebGL2RenderingContext) => {
      console.warn(
        '[Renderer] Node-capable renderer unavailable — falling back to WebGLRenderer with GLSL materials.'
      );
      // Pin before any host resolves: every material host re-reads the backend
      // from the URL / storage (`tsl`, or the default) and would find the node
      // modules loaded — NodeMaterials on a WebGLRenderer.
      pinSessionMaterialBackend({ backend: 'glsl', reason: 'renderer-fallback' });
      updateRendererDiagnostics({ materialBackend: 'glsl' });
      countGlslBoot('renderer-fallback');
      if (hasSceneResolvedTsl()) throw new MaterialBackendFallbackError();
      return createWebGLRenderer(context);
    };

    const decision: RendererApiDecision = await decideRendererApi({
      preference,
      nativeAllowed: canEnableNativeWebgpu(),
      previousFailure: options.previousBootFailure ?? null,
      captureMode: options.captureMode ?? false,
      ...(contextAttributes.powerPreference && contextAttributes.powerPreference !== 'default'
        ? { powerPreference: contextAttributes.powerPreference }
        : {}),
    });
    updateRendererDiagnostics({ rendererApiReason: decision.reason });

    if (decision.api === 'webgpu') {
      const nativeRenderer = await createNodeRenderer({
        parameters: nativeWebGPURendererParameters(canvasProps, contextAttributes),
        contextOptions,
        clearOpaque: true,
      });
      if (nativeRenderer) return forwardZOnWebGlFallback(nativeRenderer);
      // Nothing usable came back (three's own WebGL2 fallback failed too).
      // The WebGL2 rung below asks this canvas for a context; if WebGPU
      // already configured it, that returns null and the GLSL rung takes over.
      console.warn('[Renderer] Native WebGPU did not start — trying the WebGL2 backend.');
    }

    // The node WebGL2 backend would build its own attribute object (antialias
    // from its internal sample count; no power preference, caveat flag, or
    // preserveDrawingBuffer). Create the context the boot probe proved instead —
    // the same object THREE.WebGLRenderer would request — and hand it over.
    // R3F hands us its DOM canvas; three's OffscreenCanvas typing is a stub.
    const canvas = (canvasProps.canvas as HTMLCanvasElement | undefined) ?? createCanvasElement();
    webglParameters.canvas = canvas;
    const context = canvas.getContext(
      GL_CONTEXT_NAME,
      webGLContextAttributesFor(webglParameters)
    ) as WebGL2RenderingContext | null;
    // No context: nothing was created on this canvas, so the classic renderer's
    // own request (same attributes) is the first real one — and its throw is the
    // one bootCrashGuard records.
    if (!context) return fallBackToGlsl();

    const nodeRenderer = await createNodeRenderer({
      parameters: {
        ...webglParameters,
        context,
        forceWebGL: true,
        trackTimestamp: true,
        reversedDepthBuffer: reversedDepthFor('webgl2'),
      },
      contextOptions,
      clearOpaque: false,
    });
    return nodeRenderer ?? fallBackToGlsl(context);
  }

  // The GLSL escape hatch (or an authoring Canvas): classic WebGLRenderer.
  // Count the choice handed in, not a fresh read of the URL: the debug panel's
  // GLSL pick under `?material=tsl` still resolves `query-tsl` from the URL.
  const requested = getSessionMaterialBackend() ?? requestedMaterialBackend();
  countGlslBoot(requested.backend === 'glsl' ? requested.reason : 'stored-glsl');
  if (preference === 'webgpu') {
    // GLSL materials crash inside WebGPURenderer's node pipeline (PRs #252,
    // #253): `webgpu` means nothing here. Not persisted — the preference still
    // applies the next time the session is on node materials.
    console.warn(
      '[Renderer] ?renderer=webgpu is ignored on the GLSL material backend — WebGLRenderer. ' +
        'See docs/reference/RENDERER_CONTRACT.md.'
    );
  }
  return createWebGLRenderer();
}

interface BackendDepthState {
  // Read the WebGPU flag, not its WebGL twin: the build's --chunks check treats
  // that class name in the entry as the node stack having leaked into it.
  isWebGPUBackend?: boolean;
  state?: { setReversedDepth?(reversed: boolean): void };
}

/**
 * The native rung asks for reversed-Z. When WebGPU fails inside `init()`,
 * three builds its own WebGL2 backend from the same parameters, and that
 * backend honours `reversedDepthBuffer` through `EXT_clip_control`. The WebGL2
 * backend stays forward-Z (see `reversedDepthFor`), so turn it back off before
 * anything is drawn.
 */
function forwardZOnWebGlFallback(renderer: GameRenderer): GameRenderer {
  const node = renderer as GameRenderer & { reversedDepthBuffer?: boolean; backend?: BackendDepthState };
  if (!node.backend || node.backend.isWebGPUBackend === true || node.reversedDepthBuffer !== true) return renderer;
  node.reversedDepthBuffer = false;
  node.backend.state?.setReversedDepth?.(false);
  return renderer;
}

/** Constructor surface of `three/webgpu`'s WebGPURenderer that we depend on. */
export interface NodeRendererParameters extends Omit<THREE.WebGLRendererParameters, 'context'> {
  /** WebGL2 backend only: use this context instead of calling `getContext`. */
  context?: WebGL2RenderingContext;
  /** True keeps the WebGL2 backend; false lets the renderer negotiate WebGPU. */
  forceWebGL?: boolean;
  trackTimestamp?: boolean;
  /** Reversed-Z (`reversedDepthFor`). */
  reversedDepthBuffer?: boolean;
}

/** What the native WebGPU path passes — and nothing else. */
export interface NativeWebGPURendererParameters {
  canvas?: THREE.WebGLRendererParameters['canvas'];
  /** WebGPUBackend maps this straight to the canvas `alphaMode`. */
  alpha: true;
  /**
   * Renderer MSAA (`samples`) on its own frame-buffer target — not a canvas
   * flag. Derived from the post AA tier, never from the WebGL envelope: see
   * `nodeRendererAntialias`.
   */
  antialias: boolean;
  /** No pass in the node post pipeline uses stencil. */
  stencil: false;
  /** Forwarded by three to `requestAdapter` only. Absent means the UA default. */
  powerPreference?: GPUPowerPreference;
  forceWebGL: false;
  /**
   * GPU frame time for the render-scale valve (#466 Phase B). Native WebGPU
   * uses `timestamp-query`, which three requests when the adapter has it.
   */
  trackTimestamp: true;
  /**
   * Reversed-Z (#609 item 5): near → 1, far → 0 in a float depth buffer, so
   * precision is spent at range instead of in the first metre. three flips the
   * projection, the depth compare, the clear and the shadow compare with it.
   */
  reversedDepthBuffer: boolean;
}

/**
 * Explicit native WebGPU configuration, instead of spreading WebGL context
 * attributes into WebGPURenderer and hoping they mean something there.
 *
 * - `alpha: true` → `alphaMode: 'premultiplied'`, the convention every
 *   transparent material is authored against (`SHARED_CONTEXT_ATTRIBUTES.
 *   premultipliedAlpha`). `alpha: false` would configure `'opaque'`. The opaque
 *   look comes from the clear alpha instead (`setClearAlpha(1)` after init).
 * - `antialias` from the post AA tier (`nodeRendererAntialias`), not the
 *   envelope: on WebGPU it multisamples the renderer's own output target, which
 *   only ever receives the node RenderPipeline's final fullscreen quad.
 * - `powerPreference` from the envelope; WebGPU has no `'default'`, so that maps
 *   to "unspecified".
 * - No `failIfMajorPerformanceCaveat`: not a WebGPU concept. A missing adapter
 *   already falls back inside three.
 * - No `device`: WebGPURenderer is the session's only `requestDevice()` caller;
 *   gpu-chores adopt `backend.device` (gpuChores/device.ts).
 */
export function nativeWebGPURendererParameters(
  canvasProps: Pick<THREE.WebGLRendererParameters, 'canvas'>,
  creation: { powerPreference?: WebGLPowerPreference }
): NativeWebGPURendererParameters {
  const powerPreference =
    creation.powerPreference && creation.powerPreference !== 'default'
      ? creation.powerPreference
      : undefined;
  return {
    ...(canvasProps.canvas ? { canvas: canvasProps.canvas } : {}),
    alpha: true,
    antialias: nodeRendererAntialias(),
    stencil: false,
    ...(powerPreference ? { powerPreference } : {}),
    forceWebGL: false,
    trackTimestamp: true,
    reversedDepthBuffer: reversedDepthFor('webgpu'),
  };
}

/**
 * Whether the node renderer's own output target should be multisampled.
 *
 * The node post chain renders the scene into its own PassNode target and edge
 * AA is SMAA inside the chain (`nodeStructureFor` maps `msaa4` to `smaa`: GTAO
 * and the god-ray march sample the scene depth, which a multisampled depth
 * texture cannot serve on native WebGPU). Every AA tier therefore leaves the
 * output target single-sampled — MSAA there would only resolve a fullscreen
 * quad. A function rather than a literal so a future tier that does draw
 * geometry into the output target has one place to say so.
 */
function nodeRendererAntialias(): boolean {
  return false;
}

function createCanvasElement(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.style.display = 'block';
  return canvas;
}

interface NodeRendererModule extends NodeClassExports {
  WebGPURenderer: new (
    parameters?: NodeRendererParameters | NativeWebGPURendererParameters
  ) => THREE.WebGLRenderer & {
    init(): Promise<void>;
  };
}

interface NodeRendererRequest {
  parameters: NodeRendererParameters | NativeWebGPURendererParameters;
  contextOptions?: RendererContextOptions;
  /**
   * Native path: `alpha: true` makes the renderer's default clear alpha 0, which
   * on a premultiplied canvas lets the page show through. Clear opaque instead,
   * as WebGLBackground does on the WebGL paths.
   */
  clearOpaque: boolean;
}

/**
 * Build the node-capable renderer, or null when it cannot be created.
 *
 * `three/webgpu` is imported lazily so the GLSL escape hatch never pays for the
 * WebGPU bundle, and every failure mode (missing module, no adapter, init
 * rejection) resolves to null rather than throwing into the Canvas.
 */
async function createNodeRenderer(
  request: NodeRendererRequest
): Promise<GameRenderer | null> {
  try {
    // Load the node renderer, every TSL material module and the node post
    // pipeline together: the Canvas `gl` callback awaits this, so materials and
    // post built later in the scene can stay synchronous and find them resolved.
    // sharedInstancePrograms only matters to the node renderer: it rides this
    // import rather than the entry chunk.
    const [nodeModule, , , { shareInstancePrograms }] = await Promise.all([
      import('three/webgpu') as unknown as Promise<NodeRendererModule>,
      loadNodeMaterials(),
      loadNodePost(),
      import('./sharedInstancePrograms'),
    ]);
    const { WebGPURenderer } = nodeModule;
    // `parameters` already carries the boot graphics contract (#463) and
    // `trackTimestamp` for the render-scale valve (#466 Phase B).
    const renderer = new WebGPURenderer(request.parameters);
    await renderer.init();
    if (request.clearOpaque) renderer.setClearAlpha(1);

    // Guard for the node library's class-identity lookups. At r185 `three` and
    // `three/webgpu` share one core and this bridges nothing; it re-registers
    // what a later bump might split apart again. See nodeLibraryBridge.ts.
    bridgeCoreNodeClasses(renderer, nodeModule);

    // Every InstancedMesh shares its material's program instead of compiling
    // its own (instance matrices as attributes, not a per-mesh uniform block).
    shareInstancePrograms(renderer);

    if (request.contextOptions) {
      applyRendererContextOptions(renderer, request.contextOptions);
    }
    updateRendererDiagnostics({ materialBackend: 'tsl' });
    const device = extractRendererGpuDevice(renderer);
    registerSessionGpuDevice(device);
    return renderer;
  } catch (error) {
    console.warn('[Renderer] WebGPURenderer initialization failed', error);
    return null;
  }
}
