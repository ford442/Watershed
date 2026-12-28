import * as THREE from 'three';

import {
  createGameRenderer,
  nativeWebGPURendererParameters,
  RendererUnavailableError,
  type GameRenderer,
} from './createRenderer';
import {
  CAPTURE_ENVELOPE,
  DEGRADED_ENVELOPE,
  HARDWARE_ENVELOPE,
  rendererContextAttributesFor,
} from './probeGraphicsCapability';
import { getRendererShadowMapSize } from './applyRendererContextOptions';
import {
  deriveRendererContextOptions,
  toContextAttributes,
} from './deriveRendererContextOptions';
import { createWaterMaterial } from '../materials/water/createWaterMaterial';
import { getRendererDiagnostics } from './rendererState';
import { resetSessionRendererApi } from './rendererApi';

/**
 * jsdom has no `navigator.gpu`. Native WebGPU tests install one whose adapter
 * is hardware (or whatever the test asks for); the test double's
 * WebGPURenderer then reports a WebGPU backend for `forceWebGL: false`.
 */
function installNavigatorGpu(adapter: unknown = { info: { isFallbackAdapter: false } }) {
  Object.defineProperty(navigator, 'gpu', {
    configurable: true,
    value: { requestAdapter: () => Promise.resolve(adapter) },
  });
}

function removeNavigatorGpu() {
  Reflect.deleteProperty(navigator, 'gpu');
}

const HIGH = deriveRendererContextOptions('high');

afterEach(() => {
  resetSessionRendererApi();
  removeNavigatorGpu();
});

// ---------------------------------------------------------------------------
// jsdom has no native WebGL context. Provide a minimal fake context so
// the node renderer double (a WebGLRenderer subclass) can be instantiated.
// This is test scaffolding only; it does not change renderer behavior.
// ---------------------------------------------------------------------------

const WEBGL_CONSTANTS: Record<string, number> = {
  VERSION: 0x1f02,
  VENDOR: 0x1f00,
  RENDERER: 0x1f01,
  SHADING_LANGUAGE_VERSION: 0x8b8c,
  MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8b4d,
  MAX_TEXTURE_IMAGE_UNITS: 0x8872,
  MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c,
  MAX_VERTEX_ATTRIBS: 0x8869,
  MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb,
  MAX_FRAGMENT_UNIFORM_VECTORS: 0x8dfd,
  MAX_VARYING_VECTORS: 0x8dfc,
  MAX_TEXTURE_SIZE: 0x0d33,
  MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c,
  MAX_RENDERBUFFER_SIZE: 0x84e8,
  MAX_VIEWPORT_DIMS: 0x0d3a,
  RED_BITS: 0x0d52,
  GREEN_BITS: 0x0d53,
  BLUE_BITS: 0x0d54,
  ALPHA_BITS: 0x0d55,
  DEPTH_BITS: 0x0d56,
  STENCIL_BITS: 0x0d57,
  SCISSOR_BOX: 0x0c10,
  VIEWPORT: 0x0ba2,
  BLEND: 0x0be2,
  CULL_FACE: 0x0b44,
  DEPTH_TEST: 0x0b71,
  POLYGON_OFFSET_FILL: 0x8037,
  SCISSOR_TEST: 0x0c11,
  STENCIL_TEST: 0x0b90,
  SAMPLE_ALPHA_TO_COVERAGE: 0x809e,
  SAMPLE_COVERAGE: 0x80a0,
  UNPACK_FLIP_Y_WEBGL: 0x9240,
  UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
  UNPACK_ALIGNMENT: 0x0cf5,
  TEXTURE0: 0x84c0,
  ARRAY_BUFFER: 0x8892,
  ELEMENT_ARRAY_BUFFER: 0x8893,
  TEXTURE_2D: 0x0de1,
  TEXTURE_CUBE_MAP: 0x8513,
  RGBA: 0x1908,
  UNSIGNED_BYTE: 0x1401,
  FLOAT: 0x1406,
  NEAREST: 0x2600,
  LINEAR: 0x2601,
  CLAMP_TO_EDGE: 0x812f,
  REPEAT: 0x2901,
  MIRRORED_REPEAT: 0x8370,
  FRONT: 0x0404,
  BACK: 0x0405,
  FRONT_AND_BACK: 0x0408,
  CW: 0x0900,
  CCW: 0x0901,
  LESS: 0x0201,
  LEQUAL: 0x0203,
  GREATER: 0x0204,
  GEQUAL: 0x0206,
  EQUAL: 0x0202,
  NOTEQUAL: 0x0205,
  ALWAYS: 0x0207,
  NEVER: 0x0200,
  ONE: 0x0001,
  ZERO: 0x0000,
  SRC_ALPHA: 0x0302,
  ONE_MINUS_SRC_ALPHA: 0x0303,
  DST_ALPHA: 0x0304,
  ONE_MINUS_DST_ALPHA: 0x0305,
  SRC_COLOR: 0x0300,
  ONE_MINUS_SRC_COLOR: 0x0301,
  DST_COLOR: 0x0306,
  ONE_MINUS_DST_COLOR: 0x0307,
  FUNC_ADD: 0x8006,
  FUNC_SUBTRACT: 0x800a,
  FUNC_REVERSE_SUBTRACT: 0x800b,
  MIN: 0x8007,
  MAX: 0x8008,
  FRAMEBUFFER_COMPLETE: 0x8cd5,
  COLOR_ATTACHMENT0: 0x8ce0,
  DEPTH_ATTACHMENT: 0x8d00,
  STENCIL_ATTACHMENT: 0x8d20,
  DEPTH_STENCIL_ATTACHMENT: 0x821a,
  RENDERBUFFER: 0x8d41,
  DEPTH_COMPONENT16: 0x81a5,
  STENCIL_INDEX8: 0x8d48,
  DEPTH_STENCIL: 0x84f9,
  RGBA4: 0x8056,
  RGB5_A1: 0x8057,
  RGB565: 0x8d62,
  COMPILE_STATUS: 0x8b81,
  LINK_STATUS: 0x8b82,
  VERTEX_SHADER: 0x8b31,
  FRAGMENT_SHADER: 0x8b30,
  FLOAT_VEC2: 0x8b50,
  FLOAT_VEC3: 0x8b51,
  FLOAT_VEC4: 0x8b52,
  INT_VEC2: 0x8b53,
  INT_VEC3: 0x8b54,
  INT_VEC4: 0x8b55,
  BOOL: 0x8b56,
  BOOL_VEC2: 0x8b57,
  BOOL_VEC3: 0x8b58,
  BOOL_VEC4: 0x8b59,
  FLOAT_MAT2: 0x8b5a,
  FLOAT_MAT3: 0x8b5b,
  FLOAT_MAT4: 0x8b5c,
  SAMPLER_2D: 0x8b5e,
  SAMPLER_CUBE: 0x8b60,
  COMPRESSED_TEXTURE_S3TC: 0x83f0,
  COMPRESSED_RGB_S3TC_DXT1_EXT: 0x83f1,
  COMPRESSED_RGBA_S3TC_DXT1_EXT: 0x83f2,
  COMPRESSED_RGBA_S3TC_DXT3_EXT: 0x83f3,
  COMPRESSED_RGBA_S3TC_DXT5_EXT: 0x83f4,
  TEXTURE_MAX_ANISOTROPY_EXT: 0x84fe,
  HALF_FLOAT: 0x140b,
  HALF_FLOAT_OES: 0x8d61,
};

function createMockWebGLContext(canvas: HTMLCanvasElement): WebGLRenderingContext {
  const handlers: Record<string, unknown> = {
    canvas,
    drawingBufferWidth: canvas.width,
    drawingBufferHeight: canvas.height,
    getExtension: vi.fn(() => null),
    getSupportedExtensions: vi.fn(() => []),
    // THREE reads this back when handed an external `context`. It always
    // requests `alpha: true`, so that is what a real context reports.
    getContextAttributes: vi.fn(() => ({ alpha: true, depth: true, premultipliedAlpha: true })),
    getParameter: vi.fn((p: number) => {
      if (p === WEBGL_CONSTANTS['VERSION']) return 'WebGL 1.0 (Mock)';
      if (p === WEBGL_CONSTANTS['VENDOR']) return 'Mock Vendor';
      if (p === WEBGL_CONSTANTS['RENDERER']) return 'Mock Renderer';
      if (p === WEBGL_CONSTANTS['SHADING_LANGUAGE_VERSION']) return 'WebGL ES 3.0 (Mock)';
      if (p === WEBGL_CONSTANTS['MAX_COMBINED_TEXTURE_IMAGE_UNITS']) return 8;
      if (p === WEBGL_CONSTANTS['MAX_TEXTURE_IMAGE_UNITS']) return 8;
      if (p === WEBGL_CONSTANTS['MAX_VERTEX_TEXTURE_IMAGE_UNITS']) return 4;
      if (p === WEBGL_CONSTANTS['MAX_VERTEX_ATTRIBS']) return 16;
      if (p === WEBGL_CONSTANTS['MAX_VERTEX_UNIFORM_VECTORS']) return 256;
      if (p === WEBGL_CONSTANTS['MAX_FRAGMENT_UNIFORM_VECTORS']) return 256;
      if (p === WEBGL_CONSTANTS['MAX_VARYING_VECTORS']) return 16;
      if (p === WEBGL_CONSTANTS['MAX_TEXTURE_SIZE']) return 4096;
      if (p === WEBGL_CONSTANTS['MAX_CUBE_MAP_TEXTURE_SIZE']) return 4096;
      if (p === WEBGL_CONSTANTS['MAX_RENDERBUFFER_SIZE']) return 4096;
      if (p === WEBGL_CONSTANTS['MAX_VIEWPORT_DIMS']) return new Int32Array([4096, 4096]);
      if (p === WEBGL_CONSTANTS['SCISSOR_BOX']) return new Int32Array([0, 0, canvas.width, canvas.height]);
      if (p === WEBGL_CONSTANTS['VIEWPORT']) return new Int32Array([0, 0, canvas.width, canvas.height]);
      if (p === WEBGL_CONSTANTS['RED_BITS'] || p === WEBGL_CONSTANTS['GREEN_BITS'] || p === WEBGL_CONSTANTS['BLUE_BITS'] || p === WEBGL_CONSTANTS['ALPHA_BITS']) return 8;
      if (p === WEBGL_CONSTANTS['DEPTH_BITS']) return 24;
      if (p === WEBGL_CONSTANTS['STENCIL_BITS']) return 8;
      return 0;
    }),
    getShaderPrecisionFormat: vi.fn(() => ({ precision: 23, rangeMin: 127, rangeMax: 127 })),
    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    getShaderInfoLog: vi.fn(() => ''),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    getProgramInfoLog: vi.fn(() => ''),
    deleteProgram: vi.fn(),
    useProgram: vi.fn(),
    createBuffer: vi.fn(() => ({})),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    deleteBuffer: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    disableVertexAttribArray: vi.fn(),
    createTexture: vi.fn(() => ({})),
    bindTexture: vi.fn(),
    texImage2D: vi.fn(),
    texParameteri: vi.fn(),
    texParameterf: vi.fn(),
    activeTexture: vi.fn(),
    deleteTexture: vi.fn(),
    createFramebuffer: vi.fn(() => ({})),
    bindFramebuffer: vi.fn(),
    framebufferTexture2D: vi.fn(),
    checkFramebufferStatus: vi.fn(() => WEBGL_CONSTANTS['FRAMEBUFFER_COMPLETE']),
    deleteFramebuffer: vi.fn(),
    createRenderbuffer: vi.fn(() => ({})),
    bindRenderbuffer: vi.fn(),
    renderbufferStorage: vi.fn(),
    framebufferRenderbuffer: vi.fn(),
    deleteRenderbuffer: vi.fn(),
    viewport: vi.fn(),
    scissor: vi.fn(),
    clearColor: vi.fn(),
    clear: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    blendFunc: vi.fn(),
    blendFuncSeparate: vi.fn(),
    depthFunc: vi.fn(),
    depthMask: vi.fn(),
    cullFace: vi.fn(),
    frontFace: vi.fn(),
    polygonOffset: vi.fn(),
    lineWidth: vi.fn(),
    pixelStorei: vi.fn(),
    getError: vi.fn(() => 0),
    readPixels: vi.fn(),
    drawArrays: vi.fn(),
    drawElements: vi.fn(),
    uniform1f: vi.fn(),
    uniform1i: vi.fn(),
    uniform2f: vi.fn(),
    uniform3f: vi.fn(),
    uniform4f: vi.fn(),
    uniformMatrix4fv: vi.fn(),
    uniform1fv: vi.fn(),
    uniform2fv: vi.fn(),
    uniform3fv: vi.fn(),
    uniform4fv: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    getUniformLocation: vi.fn(() => ({})),
  };

  return new Proxy({} as WebGLRenderingContext, {
    get(target, prop) {
      const key = String(prop);
      if (key in handlers) return handlers[key];
      if (key in WEBGL_CONSTANTS) return WEBGL_CONSTANTS[key];
      if (key.toUpperCase() === key) return 0;
      return vi.fn();
    },
  });
}

let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;

/** canvas.getContext through its catch-all overload — what the context doubles implement. */
type LooseGetContext = (
  this: HTMLCanvasElement,
  contextId: string,
  options?: unknown
) => RenderingContext | GPUCanvasContext | null;

/**
 * Brand flags three sets on the node renderer and its backend at runtime —
 * @types/three does not declare them on WebGLRenderer.
 */
interface RendererBrand {
  isWebGPURenderer?: boolean;
  backend?: { isWebGPUBackend?: boolean; capabilities?: { getUniformBufferLimit(): number } };
}
function brandOf(renderer: GameRenderer): RendererBrand {
  return renderer as RendererBrand;
}

beforeAll(() => {
  originalGetContext = HTMLCanvasElement.prototype.getContext;
  // The real getContext is overloaded per context id; the double serves any id,
  // so it is written against the catch-all `(string, options)` overload.
  const passThrough = originalGetContext as LooseGetContext;
  HTMLCanvasElement.prototype.getContext = function (
    this: HTMLCanvasElement,
    type: string,
    options?: unknown
  ) {
    if (type === 'webgl' || type === 'experimental-webgl' || type === 'webgl2') {
      return createMockWebGLContext(this) as unknown as RenderingContext;
    }
    return passThrough.call(this, type, options);
  } as typeof HTMLCanvasElement.prototype.getContext;
});

afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/** Every context request a canvas receives, and the context it answered with. */
function recordContextRequests(canvas: HTMLCanvasElement, grant = true) {
  const calls: Array<{ type: string; options: unknown }> = [];
  const spy = vi
    .spyOn(canvas, 'getContext')
    .mockImplementation(((type: string, options?: unknown) => {
      calls.push({ type, options });
      return grant ? (createMockWebGLContext(canvas) as unknown as RenderingContext) : null;
    }) as typeof canvas.getContext);
  return { calls, spy };
}

async function lastNodeParameters() {
  const { WebGPURenderer } = (await import('three/webgpu')) as unknown as {
    WebGPURenderer: { lastParameters: Record<string, unknown> | null };
  };
  return WebGPURenderer.lastParameters;
}

async function resetLastNodeParameters() {
  const { WebGPURenderer } = (await import('three/webgpu')) as unknown as {
    WebGPURenderer: { lastParameters: Record<string, unknown> | null };
  };
  WebGPURenderer.lastParameters = null;
}

async function nodeRendererInit() {
  const { WebGPURenderer } = (await import('three/webgpu')) as unknown as {
    WebGPURenderer: { prototype: { init(): Promise<void> } };
  };
  return WebGPURenderer.prototype;
}

describe('createGameRenderer', () => {
  const canvasProps = { canvas: document.createElement('canvas') };

  it('applies quality-derived tone mapping and color space at setup', async () => {
    const contextOptions = deriveRendererContextOptions('high');
    const renderer = await createGameRenderer(canvasProps, {
      preference: 'webgl',
      contextOptions,
    });
    expect(renderer.outputColorSpace).toBe(contextOptions.outputColorSpace);
    expect(renderer.toneMapping).toBe(contextOptions.toneMapping);
    expect(renderer.toneMappingExposure).toBe(contextOptions.toneMappingExposure);
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(renderer.shadowMap.type).toBe(THREE.PCFShadowMap);
    expect(getRendererShadowMapSize(renderer)).toBe(2048);
    expect(renderer.capabilities.logarithmicDepthBuffer).toBe(false);
    renderer.dispose();
  });

  it('keeps PCF shadow maps on for low quality, at the smallest size (#574 E.2)', async () => {
    const contextOptions = deriveRendererContextOptions('low');
    const renderer = await createGameRenderer(canvasProps, {
      preference: 'webgl',
      contextOptions,
    });
    expect(renderer.shadowMap.enabled).toBe(true);
    expect(renderer.shadowMap.type).toBe(THREE.PCFShadowMap);
    expect(getRendererShadowMapSize(renderer)).toBe(512);
    renderer.dispose();
  });

  it('applies tone mapping and shadow settings to the node renderer', async () => {
    const contextOptions = deriveRendererContextOptions('high');
    const renderer = await createGameRenderer(
      { canvas: document.createElement('canvas') },
      { preference: 'webgl', contextOptions }
    );

    expect(brandOf(renderer).isWebGPURenderer).toBe(true);
    expect(contextOptions.outputColorSpace).toBeDefined();
    expect(renderer.outputColorSpace).toBe(contextOptions.outputColorSpace);
    expect(renderer.toneMapping).toBe(contextOptions.toneMapping);
    expect(getRendererShadowMapSize(renderer)).toBe(contextOptions.shadowMapSize);
    renderer.dispose();
  });

  it('forwards the derived context attributes to the GL context request', async () => {
    const canvas = document.createElement('canvas');
    const { calls, spy } = recordContextRequests(canvas);

    const renderer = await createGameRenderer(
      { canvas },
      { preference: 'webgl', contextOptions: deriveRendererContextOptions('high') }
    );

    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0].options).toMatchObject({
      antialias: false,
      depth: true,
      stencil: false,
      premultipliedAlpha: true,
      failIfMajorPerformanceCaveat: true,
      powerPreference: 'high-performance',
    });

    spy.mockRestore();
    renderer.dispose();
  });

  it('forwards the negotiated envelope, so a degraded machine gets a context', async () => {
    // Both envelopes that relax the caveat check: the degraded player machine
    // the probe landed on, and the capture harness that pins its own.
    const degradedCanvas = document.createElement('canvas');
    const degradedRequests = recordContextRequests(degradedCanvas);
    const degraded = await createGameRenderer(
      { canvas: degradedCanvas },
      { preference: 'webgl', contextOptions: deriveRendererContextOptions('low', { envelope: DEGRADED_ENVELOPE }) }
    );

    const capturedCanvas = document.createElement('canvas');
    const capturedRequests = recordContextRequests(capturedCanvas);
    const captured = await createGameRenderer(
      { canvas: capturedCanvas },
      { preference: 'webgl', contextOptions: deriveRendererContextOptions('ultra', { envelope: CAPTURE_ENVELOPE }) }
    );

    // Visual smoke / CI run headless Chromium on SwiftShader: if either of these
    // requested the caveat check, the harness would get no context at all.
    const seen = [...degradedRequests.calls, ...capturedRequests.calls];
    expect(seen).toHaveLength(2);
    expect(
      seen.every((call) => (call.options as Record<string, unknown>)['failIfMajorPerformanceCaveat'] === false)
    ).toBe(true);

    degradedRequests.spy.mockRestore();
    capturedRequests.spy.mockRestore();
    degraded.dispose();
    captured.dispose();
  });

  it('requests exactly the attributes the boot probe tested', async () => {
    // The probe's whole value is that a green probe means a green renderer. If
    // these two attribute objects can drift apart, a probe can pass while the
    // real context request fails — the bug, with extra latency.
    const canvas = document.createElement('canvas');
    const { calls, spy } = recordContextRequests(canvas);

    const renderer = await createGameRenderer(
      { canvas },
      { preference: 'webgl', contextOptions: deriveRendererContextOptions('high', { envelope: HARDWARE_ENVELOPE }) }
    );

    const probed = rendererContextAttributesFor(HARDWARE_ENVELOPE);
    const requested = calls[0].options as Record<string, unknown>;
    for (const key of [
      'depth',
      'stencil',
      'antialias',
      'premultipliedAlpha',
      'powerPreference',
      'failIfMajorPerformanceCaveat',
    ] as const) {
      expect(requested[key]).toBe(probed[key]);
    }

    spy.mockRestore();
    renderer.dispose();
  });

  it("asks for backbuffer MSAA on a tool Canvas, the only AA it gets", async () => {
    const canvas = document.createElement('canvas');
    const { calls, spy } = recordContextRequests(canvas);

    const renderer = await createGameRenderer(
      { canvas },
      { preference: 'webgl', contextOptions: HIGH, surface: 'tool' }
    );

    expect((calls[0]!.options as Record<string, unknown>)['antialias']).toBe(true);

    spy.mockRestore();
    renderer.dispose();
  });

  it('does not let the contract clobber the caller preserveDrawingBuffer', async () => {
    const canvas = document.createElement('canvas');
    const { calls, spy } = recordContextRequests(canvas);

    const renderer = await createGameRenderer(
      { canvas, preserveDrawingBuffer: true },
      { preference: 'webgl', contextOptions: deriveRendererContextOptions('high') }
    );

    // ?screenshot=1 sets this on the Canvas side; the derived attributes are
    // spread after canvasProps, so they must not carry a preserveDrawingBuffer
    // of their own.
    expect((calls[0].options as Record<string, unknown>)['preserveDrawingBuffer']).toBe(true);

    spy.mockRestore();
    renderer.dispose();
  });
});

describe('createGameRenderer renderer ladder (#609)', () => {
  /**
   * 1. The node renderer (`WebGPURenderer`) is the only renderer.
   * 2. Its graphics API comes from `decideRendererApi`: native WebGPU for
   *    `auto` on a hardware adapter or for `?renderer=webgpu`, WebGL2 for
   *    `?renderer=webgl` — and native only while `canEnableNativeWebgpu()`.
   * 3. Where neither starts, `RendererUnavailableError` — there is no classic
   *    renderer to fall back to.
   */

  it('builds the node renderer on its WebGL2 backend for ?renderer=webgl', async () => {
    const renderer = await createGameRenderer(
      { canvas: document.createElement('canvas') },
      { preference: 'webgl', contextOptions: HIGH }
    );

    expect(brandOf(renderer).isWebGPURenderer).toBe(true);
    // forceWebGL: WebGL2 on the wire, node materials above it.
    expect(brandOf(renderer).backend?.isWebGPUBackend).toBe(false);
    renderer.dispose();
  });

  it('picks native WebGPU on auto when the adapter probe passes', async () => {
    installNavigatorGpu();
    const renderer = await createGameRenderer({ canvas: document.createElement('canvas') }, { preference: 'auto', contextOptions: HIGH });

    expect(brandOf(renderer).backend?.isWebGPUBackend).toBe(true);
    expect(getRendererDiagnostics().rendererApiReason).toBe('auto-webgpu');
    renderer.dispose();
  });

  it.each([
    ['no navigator.gpu', () => removeNavigatorGpu(), {}, 'auto-no-gpu'],
    ['a software adapter', () => installNavigatorGpu({ info: { isFallbackAdapter: true } }), {}, 'auto-fallback-adapter'],
    ['no adapter', () => installNavigatorGpu(null), {}, 'auto-no-adapter'],
    ['a previous context loss', () => installNavigatorGpu(), { previousBootFailure: 'context-lost' as const }, 'auto-previous-failure'],
    ['a capture run', () => installNavigatorGpu(), { captureMode: true }, 'auto-capture'],
  ])('keeps auto on WebGL2 with %s', async (_label, arrange, extra, reason) => {
    arrange();
    const renderer = await createGameRenderer(
      { canvas: document.createElement('canvas') },
      { preference: 'auto', contextOptions: HIGH, ...extra }
    );

    expect(brandOf(renderer).isWebGPURenderer).toBe(true);
    expect(brandOf(renderer).backend?.isWebGPUBackend).toBe(false);
    expect(getRendererDiagnostics().rendererApiReason).toBe(reason);
    renderer.dispose();
  });

  it('negotiates native WebGPU for ?renderer=webgpu when navigator.gpu exists (epic #434 C)', async () => {
    installNavigatorGpu();
    const renderer = await createGameRenderer(
      { canvas: document.createElement('canvas') },
      { preference: 'webgpu', contextOptions: HIGH }
    );

    expect(brandOf(renderer).isWebGPURenderer).toBe(true);
    // forceWebGL: false — the renderer, not the gate, now picks the backend.
    expect(brandOf(renderer).backend?.isWebGPUBackend).toBe(true);
    renderer.dispose();
  });

  it('keeps a WebGL2 backend for ?renderer=webgpu where navigator.gpu is missing', async () => {
    removeNavigatorGpu();
    const renderer = await createGameRenderer(
      { canvas: document.createElement('canvas') },
      { preference: 'webgpu', contextOptions: HIGH }
    );

    expect(brandOf(renderer).isWebGPURenderer).toBe(true);
    expect(brandOf(renderer).backend?.isWebGPUBackend).toBe(false);
    expect(getRendererDiagnostics().rendererApiReason).toBe('query-webgpu-no-gpu');
    renderer.dispose();
  });

  it("turns reversed-Z back off when three's own WebGL2 fallback takes the native rung", async () => {
    installNavigatorGpu();
    const setReversedDepth = vi.fn();
    // What r185 does when WebGPU fails inside init(): a WebGLBackend built from
    // the same parameters, which applies reversedDepthBuffer via EXT_clip_control.
    const initSpy = vi.spyOn(await nodeRendererInit(), 'init').mockImplementationOnce(async function (this: object) {
      Object.assign(this, {
        reversedDepthBuffer: true,
        backend: { isWebGPUBackend: false, isWebGLBackend: true, state: { setReversedDepth } },
      });
    });
    try {
      const renderer = await createGameRenderer(
        { canvas: document.createElement('canvas') },
        { preference: 'webgpu', contextOptions: HIGH }
      );
      expect((renderer as GameRenderer & { reversedDepthBuffer?: boolean }).reversedDepthBuffer).toBe(false);
      expect(setReversedDepth).toHaveBeenCalledWith(false);
      renderer.dispose();
    } finally {
      initSpy.mockRestore();
    }
  });

  it('builds one program per material for every InstancedMesh on the node renderer (#576 A.1)', async () => {
    const renderer = await createGameRenderer(
      { canvas: document.createElement('canvas') },
      { preference: 'webgl', contextOptions: HIGH }
    );
    // sharedInstancePrograms.ts: no instance-matrix uniform block fits, so the
    // matrices are instanced attributes and the source is shared across meshes.
    expect(brandOf(renderer).backend?.capabilities?.getUniformBufferLimit()).toBe(0);
    renderer.dispose();
  });

  it('pairs the TSL water material with the node renderer', async () => {
    const renderer = await createGameRenderer(
      { canvas: document.createElement('canvas') },
      { preference: 'webgl', contextOptions: HIGH }
    );

    // createGameRenderer has awaited the node modules, so the host is synchronous.
    const water = createWaterMaterial({
      init: {
        flowSpeed: 1.2,
        waterColor: '#2a6f8a',
        deepColor: '#123a4a',
        foamColor: '#ffffff',
        edgeHighlight: '#9fe8ff',
      },
    });

    expect(water.material.type).toBe('MeshBasicNodeMaterial');
    expect(brandOf(renderer).isWebGPURenderer).toBe(true);

    // NOTE: node materials cannot be *compiled* in jsdom — the test double for
    // WebGPURenderer is a classic WebGLRenderer, which has no node pipeline.
    // Real compilation is covered by the visual smoke run on a GPU.
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), water.material));
    expect(scene.children).toHaveLength(1);

    renderer.dispose();
  });

  describe('when no node renderer can start', () => {
    let warnSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => {
      warnSpy.mockRestore();
    });

    it('throws RendererUnavailableError when the WebGL2 context is refused, building no renderer', async () => {
      await resetLastNodeParameters();
      const canvas = document.createElement('canvas');
      const { calls, spy } = recordContextRequests(canvas, false);

      await expect(
        createGameRenderer({ canvas }, {
          preference: 'webgl',
          contextOptions: deriveRendererContextOptions('high'),
        })
      ).rejects.toBeInstanceOf(RendererUnavailableError);

      // One request, the probed attributes; nothing retried with other attributes.
      expect(calls).toHaveLength(1);
      expect(calls[0].type).toBe('webgl2');
      expect(await lastNodeParameters()).toBeNull();

      spy.mockRestore();
    });

    it('throws RendererUnavailableError when the node renderer fails to init, after handing it the probed context', async () => {
      const initSpy = vi.spyOn(await nodeRendererInit(), 'init').mockRejectedValueOnce(new Error('init failed'));
      const canvas = document.createElement('canvas');
      const { calls, spy } = recordContextRequests(canvas);

      await expect(
        createGameRenderer({ canvas }, {
          preference: 'webgl',
          contextOptions: deriveRendererContextOptions('high'),
        })
      ).rejects.toBeInstanceOf(RendererUnavailableError);

      // One context on this canvas, ever, and it is the one the node renderer got.
      expect(calls).toHaveLength(1);
      expect((await lastNodeParameters())?.['context']).toBe(spy.mock.results[0].value);
      expect(warnSpy).toHaveBeenCalledWith('[Renderer] WebGPURenderer initialization failed', expect.any(Error));

      initSpy.mockRestore();
      spy.mockRestore();
    });

    it('drops from native WebGPU to the WebGL2 backend, on the probed context, when native init fails', async () => {
      installNavigatorGpu();
      const initSpy = vi.spyOn(await nodeRendererInit(), 'init').mockRejectedValueOnce(new Error('no device'));
      const canvas = document.createElement('canvas');
      const { calls, spy } = recordContextRequests(canvas);

      const renderer = await createGameRenderer({ canvas }, {
        preference: 'webgpu',
        contextOptions: deriveRendererContextOptions('high', { envelope: HARDWARE_ENVELOPE }),
      });

      expect(brandOf(renderer).isWebGPURenderer).toBe(true);
      expect(brandOf(renderer).backend?.isWebGPUBackend).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Native WebGPU did not start'));
      // The WebGL2 rung asks with the probed attributes and hands that context over
      // (the test double's native attempt also touches the canvas, hence the last call).
      const params = await lastNodeParameters();
      expect(calls.at(-1)?.options).toEqual(rendererContextAttributesFor(HARDWARE_ENVELOPE));
      expect(params?.['forceWebGL']).toBe(true);
      expect(params?.['context']).toBe(spy.mock.results.at(-1)?.value);

      initSpy.mockRestore();
      spy.mockRestore();
      renderer.dispose();
    });

    it('throws RendererUnavailableError when native WebGPU and its WebGL2 fallback both fail', async () => {
      installNavigatorGpu();
      const initSpy = vi.spyOn(await nodeRendererInit(), 'init').mockRejectedValue(new Error('init failed'));

      await expect(
        createGameRenderer(
          { canvas: document.createElement('canvas') },
          { preference: 'webgpu', contextOptions: HIGH }
        )
      ).rejects.toBeInstanceOf(RendererUnavailableError);
      expect(initSpy).toHaveBeenCalledTimes(2);

      initSpy.mockRestore();
    });
  });

  describe('surface', () => {
    it('records the API decision and registers the GPU device for a game Canvas', async () => {
      const device = await import('./gpuChores/device');
      const register = vi.spyOn(device, 'registerSessionGpuDevice');

      const game = await createGameRenderer(
        { canvas: document.createElement('canvas') },
        { preference: 'webgl', contextOptions: HIGH }
      );

      expect(getRendererDiagnostics().rendererApiReason).toBe('query-webgl');
      expect(register).toHaveBeenCalledTimes(1);

      register.mockRestore();
      game.dispose();
    });

    it("leaves the game's diagnostics and shared GPU device alone when a tool Canvas builds", async () => {
      const device = await import('./gpuChores/device');
      const game = await createGameRenderer(
        { canvas: document.createElement('canvas') },
        { preference: 'webgl', contextOptions: HIGH }
      );
      const before = { ...getRendererDiagnostics() };
      const register = vi.spyOn(device, 'registerSessionGpuDevice');

      // `auto` with no navigator.gpu would record a different reason (`auto-no-gpu`).
      const tool = await createGameRenderer(
        { canvas: document.createElement('canvas') },
        { preference: 'auto', contextOptions: HIGH, surface: 'tool' }
      );

      expect(brandOf(tool).isWebGPURenderer).toBe(true);
      expect(getRendererDiagnostics()).toEqual(before);
      expect(getRendererDiagnostics().rendererApiReason).toBe('query-webgl');
      expect(register).not.toHaveBeenCalled();

      register.mockRestore();
      tool.dispose();
      game.dispose();
    });
  });
});

describe('node renderer honors the boot graphics contract', () => {
  /**
   * The probe tests `rendererContextAttributesFor(envelope)`. The node WebGL2
   * backend would build its own attribute object (no power preference, no
   * caveat flag, antialias from its sample count), so the context is created
   * here from the probed attributes and handed over.
   */

  it.each([
    ['hardware', HARDWARE_ENVELOPE],
    ['safe', DEGRADED_ENVELOPE],
  ] as const)(
    'creates the WebGL2 context once, with the probed %s attributes',
    async (_label, envelope) => {
      const canvas = document.createElement('canvas');
      const { calls, spy } = recordContextRequests(canvas);

      const renderer = await createGameRenderer({ canvas }, {
        preference: 'webgl',
        contextOptions: deriveRendererContextOptions('high', { envelope }),
      });

      expect(brandOf(renderer).isWebGPURenderer).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0].type).toBe('webgl2');
      expect(calls[0].options).toEqual(rendererContextAttributesFor(envelope));

      // ...and the renderer was given that context, not left to ask again.
      const params = await lastNodeParameters();
      expect(params?.['context']).toBe(spy.mock.results[0].value);
      expect(params?.['forceWebGL']).toBe(true);
      expect(params?.['trackTimestamp']).toBe(true);
      expect(params?.['reversedDepthBuffer']).toBe(false);

      spy.mockRestore();
      renderer.dispose();
    }
  );

  it('carries capture mode preserveDrawingBuffer into the WebGL2 context', async () => {
    const canvas = document.createElement('canvas');
    const { calls, spy } = recordContextRequests(canvas);

    const renderer = await createGameRenderer(
      { canvas, preserveDrawingBuffer: true },
      {
        preference: 'webgl',
        contextOptions: deriveRendererContextOptions('ultra', { envelope: CAPTURE_ENVELOPE }),
      }
    );

    expect(calls[0].options).toEqual({
      ...rendererContextAttributesFor(CAPTURE_ENVELOPE),
      preserveDrawingBuffer: true,
    });

    spy.mockRestore();
    renderer.dispose();
  });

  it('configures native WebGPU explicitly: premultiplied alpha, adapter power preference, reversed-Z', async () => {
    installNavigatorGpu();
    const canvas = document.createElement('canvas');
    const renderer = await createGameRenderer({ canvas }, {
      preference: 'webgpu',
      contextOptions: deriveRendererContextOptions('high', { envelope: HARDWARE_ENVELOPE }),
    });

    expect(brandOf(renderer).backend?.isWebGPUBackend).toBe(true);
    expect(await lastNodeParameters()).toEqual({
      canvas,
      alpha: true,
      antialias: false,
      stencil: false,
      powerPreference: 'high-performance',
      forceWebGL: false,
      trackTimestamp: true,
      reversedDepthBuffer: true,
    });
    // Premultiplied canvas, opaque clear — what WebGLBackground does on WebGL.
    expect(renderer.getClearAlpha()).toBe(1);
    renderer.dispose();
  });
});

describe('nativeWebGPURendererParameters', () => {
  it('never configures an opaque canvas (alpha: false → alphaMode "opaque")', () => {
    for (const envelope of [HARDWARE_ENVELOPE, DEGRADED_ENVELOPE, CAPTURE_ENVELOPE]) {
      const params = nativeWebGPURendererParameters(
        {},
        toContextAttributes(deriveRendererContextOptions('high', { envelope }))
      );
      expect(params.alpha).toBe(true);
    }
  });

  it('passes no WebGL-only context attributes', () => {
    const params = nativeWebGPURendererParameters(
      {},
      toContextAttributes(deriveRendererContextOptions('high'))
    );
    for (const key of [
      'failIfMajorPerformanceCaveat',
      'premultipliedAlpha',
      'preserveDrawingBuffer',
      'depth',
      'context',
      'device',
    ]) {
      expect(params).not.toHaveProperty(key);
    }
  });

  it('maps the WebGL "default" power preference to unspecified', () => {
    const params = nativeWebGPURendererParameters(
      {},
      toContextAttributes(deriveRendererContextOptions('low', { envelope: DEGRADED_ENVELOPE }))
    );
    expect(params).not.toHaveProperty('powerPreference');
    expect(params.antialias).toBe(false);
  });

  it('multisamples the output target for a tool surface only (no post chain there)', () => {
    const creation = toContextAttributes(deriveRendererContextOptions('ultra'));
    expect(nativeWebGPURendererParameters({}, creation).antialias).toBe(false);
    expect(nativeWebGPURendererParameters({}, creation, 'tool').antialias).toBe(true);
  });
});
