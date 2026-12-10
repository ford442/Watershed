import * as THREE from 'three';
import type { RendererPreference } from './types';
import { applyRendererContextOptions } from './applyRendererContextOptions';
import {
  toContextAttributes,
  type RendererContextOptions,
} from './deriveRendererContextOptions';
import { decideRendererApi, reversedDepthFor, type RendererApiDecision } from './rendererApi';
import type { BootFailureReason } from './bootCrashGuard';
import { updateRendererDiagnostics } from './rendererState';
import { loadNodeMaterials } from '../materials/nodeMaterials';
import { loadNodePost } from '../components/postProcessing/nodePostLoader';
import { bridgeCoreNodeClasses, type NodeClassExports } from './nodeLibraryBridge';
import { extractRendererGpuDevice, registerSessionGpuDevice } from './gpuChores/device';
import { GL_CONTEXT_NAME, webGLContextAttributesFor } from './contextAttributes';

export interface GameRendererOptions {
  preference: RendererPreference;
  antialias?: boolean;
  powerPreference?: WebGLPowerPreference;
  /** Quality-derived tone mapping, color space, and shadow configuration. */
  contextOptions?: RendererContextOptions;
  /**
   * `game` (default) is the run's Canvas. `tool` is an authoring Canvas (the
   * Workshop) mounted over a running game: it leaves the game's renderer
   * diagnostics and the session's shared GPU device as they are.
   */
  surface?: 'game' | 'tool';
  /** How the previous boot of this tab failed (`bootCrashGuard`): `auto` keeps WebGL2 after one. */
  previousBootFailure?: BootFailureReason | null;
  /** Capture run (`?screenshot=1`): `auto` keeps the WebGL2 backend the baselines were taken on. */
  captureMode?: boolean;
}

/**
 * What the Canvas gets: the node renderer (`WebGPURenderer`, on native WebGPU or
 * its WebGL2 backend). It is typed as the classic renderer's surface because
 * that is the shape every consumer (R3F, the quality sync, the post chain) reads.
 */
export type GameRenderer = THREE.WebGLRenderer;

/**
 * No node renderer could start: not on native WebGPU and not on its WebGL2
 * backend. There is no other material language to fall back to, so this reaches
 * the ErrorBoundary and `bootCrashGuard` records it for the next boot.
 */
export class RendererUnavailableError extends Error {
  constructor() {
    super('[Renderer] No node-capable renderer could start (WebGPU and WebGL2 both failed).');
    this.name = 'RendererUnavailableError';
  }
}

/**
 * Creates the Three.js renderer for the game Canvas.
 *
 * @invariant One creation path (#609): `WebGPURenderer` with node materials, on
 *   native WebGPU when `decideRendererApi` says so and on its WebGL2 backend
 *   otherwise. On WebGL2 the context is created here from the attribute object
 *   the boot probe tested, and handed to the renderer; native WebGPU gets
 *   explicit parameters (`nativeWebGPURendererParameters`), plus reversed-Z
 *   (`reversedDepthFor`).
 *
 *   Ladder, each step only when the one above cannot start:
 *     native WebGPU → WebGPURenderer on WebGL2 → `RendererUnavailableError`.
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

  // Quality-derived context attributes (alpha/depth/stencil/caveat/…) when the
  // caller passed a contract; otherwise just the two legacy knobs. These are
  // creation-time only — see `applyRendererQualityUpdate` for what changes live.
  const contextAttributes = contextOptions
    ? toContextAttributes(contextOptions)
    : { antialias, powerPreference };

  const webglParameters: THREE.WebGLRendererParameters = {
    ...canvasProps,
    ...contextAttributes,
  };

  const decision: RendererApiDecision = await decideRendererApi({
    preference,
    previousFailure: options.previousBootFailure ?? null,
    captureMode: options.captureMode ?? false,
    ...(contextAttributes.powerPreference && contextAttributes.powerPreference !== 'default'
      ? { powerPreference: contextAttributes.powerPreference }
      : {}),
  });
  if (surface === 'game') updateRendererDiagnostics({ rendererApiReason: decision.reason });

  if (decision.api === 'webgpu') {
    const nativeRenderer = await createNodeRenderer({
      parameters: nativeWebGPURendererParameters(canvasProps, contextAttributes),
      contextOptions,
      clearOpaque: true,
      surface,
    });
    if (nativeRenderer) return forwardZOnWebGlFallback(nativeRenderer);
    // Nothing usable came back (three's own WebGL2 fallback failed too).
    // The WebGL2 rung below asks this canvas for a context; if WebGPU
    // already configured it, that returns null and the boot fails.
    console.warn('[Renderer] Native WebGPU did not start — trying the WebGL2 backend.');
  }

  // The node WebGL2 backend would build its own attribute object (antialias
  // from its internal sample count; no power preference, caveat flag, or
  // preserveDrawingBuffer). Create the context the boot probe proved instead
  // and hand it over. R3F hands us its DOM canvas; three's OffscreenCanvas
  // typing is a stub.
  const canvas = (canvasProps.canvas as HTMLCanvasElement | undefined) ?? createCanvasElement();
  webglParameters.canvas = canvas;
  const context = canvas.getContext(
    GL_CONTEXT_NAME,
    webGLContextAttributesFor(webglParameters)
  ) as WebGL2RenderingContext | null;
  if (!context) throw new RendererUnavailableError();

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
    surface,
  });
  if (!nodeRenderer) throw new RendererUnavailableError();
  return nodeRenderer;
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
 * AA is the chain's own: SMAA for `smaa`, and for `msaa4` the scene pass's
 * `samples: 4` (`aaSceneSamples`), on native WebGPU and its WebGL2 backend
 * alike. Every AA tier therefore leaves the output target single-sampled —
 * MSAA there would only resolve a fullscreen quad. A function rather than a literal so a future tier that does draw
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
  /** `tool` canvases leave the game's diagnostics and shared GPU device alone. */
  surface: 'game' | 'tool';
}

/**
 * Build the node-capable renderer, or null when it cannot be created.
 *
 * `three/webgpu` is imported lazily so the WebGPU bundle stays out of the entry
 * chunk, and every failure mode (missing module, no adapter, init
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
    if (request.surface === 'game') {
      registerSessionGpuDevice(extractRendererGpuDevice(renderer));
    }
    return renderer;
  } catch (error) {
    console.warn('[Renderer] WebGPURenderer initialization failed', error);
    return null;
  }
}
