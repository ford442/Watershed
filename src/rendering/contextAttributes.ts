/**
 * Context attributes that are identical for every quality preset.
 *
 * Its own module so that both halves of the contract can read it without an
 * import cycle: `deriveRendererContextOptions` composes the renderer's options
 * from it, and `probeGraphicsCapability` needs it to ask the *same* question the
 * renderer will later ask. A probe that requests a different attribute set than
 * the node renderer is a probe that can pass while the real context request
 * fails — the old bug, with extra latency.
 *
 * - `alpha: false` — an opaque game view. THREE always *requests* the GL context
 *   with `alpha: true` (r185), so this does not change the context itself; what
 *   it changes is `WebGLBackground`, which then clears the drawing buffer fully
 *   opaque instead of letting the page show through. Matches THREE's default;
 *   pinned so it cannot drift silently. Native WebGPU is the exception: there
 *   `alpha` *is* the canvas `alphaMode`, so that path passes `alpha: true`
 *   (premultiplied) and clears opaque itself — see `nativeWebGPURendererParameters`.
 * - `premultipliedAlpha: true` — THREE's default, and *not* only a compositing
 *   concern: `WebGLState.setBlending` picks premultiplied blend functions from
 *   this flag, so every transparent material in the game (splash particles,
 *   water, weather, VFX) is authored against `true`. Flipping it to `false`
 *   would change how all of them blend. Pinned at the value the content assumes.
 * - `depth: true` — THREE's default; required by every 3D pass and by SSAO.
 * - `stencil: false` — THREE's default since r163. No pass in either post chain
 *   uses a stencil (no mask / outline pass exists; the post pipeline's targets are
 *   `stencilBuffer: false`; the node path asks `stencil: false` too), and the
 *   default framebuffer only receives a fullscreen blit. It used to be pinned
 *   `true` "for the post stack's mask/outline passes", which cost a stencil
 *   attachment on the backbuffer for passes that never existed.
 */
export const SHARED_CONTEXT_ATTRIBUTES = {
  alpha: false,
  premultipliedAlpha: true,
  depth: true,
  stencil: false,
} as const;

/** Which Canvas a renderer serves: the run, or an authoring tool (the Workshop). */
export type RendererSurface = 'game' | 'tool';

/**
 * Whether the renderer multisamples what it draws into — the one owner of that
 * answer, for the boot probe, the WebGL2 context and the node renderer alike.
 *
 * The game never does: its post chain renders the scene into its own PassNode
 * target and owns edge AA (history for `traa`, SMAA for `smaa`, the scene pass's
 * `samples: 4` for `msaa4`, on native WebGPU and its WebGL2 backend), so MSAA on the output
 * target would only resolve a fullscreen quad. A tool surface has no post chain
 * and draws straight into that target, where this is the only AA it gets.
 */
export function nodeRendererAntialias(surface: RendererSurface = 'game'): boolean {
  return surface === 'tool';
}

/**
 * The context name THREE r185 asks for. WebGL1 is not a fallback anywhere in
 * this codebase — the node backend emits GLSL ES 3.00.
 */
export const GL_CONTEXT_NAME = 'webgl2';

/**
 * The attribute object three's classic WebGL renderer (0.185) builds from its
 * constructor parameters and hands to `getContext` — its defaults, its
 * hardcoded `alpha: true`, nothing else. It is the object the boot probe tests.
 *
 * The node renderer's WebGL2 backend builds a *different* object (antialias from
 * its internal sample count, no power preference, no caveat flag, no
 * preserveDrawingBuffer). So the context is created here,
 * from this object, and passed in as `context` — one context, the probed one.
 */
export function webGLContextAttributesFor(parameters: {
  depth?: boolean | undefined;
  stencil?: boolean | undefined;
  antialias?: boolean | undefined;
  premultipliedAlpha?: boolean | undefined;
  preserveDrawingBuffer?: boolean | undefined;
  powerPreference?: WebGLPowerPreference | undefined;
  failIfMajorPerformanceCaveat?: boolean | undefined;
}): WebGLContextAttributes {
  return {
    alpha: true,
    depth: parameters.depth ?? true,
    stencil: parameters.stencil ?? false,
    antialias: parameters.antialias ?? false,
    premultipliedAlpha: parameters.premultipliedAlpha ?? true,
    preserveDrawingBuffer: parameters.preserveDrawingBuffer ?? false,
    powerPreference: parameters.powerPreference ?? 'default',
    failIfMajorPerformanceCaveat: parameters.failIfMajorPerformanceCaveat ?? false,
  };
}
