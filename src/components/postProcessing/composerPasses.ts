import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import * as THREE from 'three';
import { GOD_RAYS_SHADER } from '../../systems/volumetric/VolumetricGodRays';
import { renderScaleViewport } from '../../rendering/renderScaleViewport';

export const CHROMATIC_ABERRATION_SHADER = {
  name: 'ChromaticAberrationShader',
  uniforms: {
    tDiffuse: { value: null },
    amount: { value: 0.0 },
    center: { value: new THREE.Vector2(0.5, 0.5) },
    radius: { value: 0.8 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float amount;
    uniform vec2 center;
    uniform float radius;
    varying vec2 vUv;

    void main() {
      vec2 delta = vUv - center;
      float dist = length(delta);
      if (dist < radius && amount > 0.0) {
        vec2 direction = normalize(delta);
        float factor = (1.0 - dist / radius) * amount;
        float r = texture2D(tDiffuse, vUv + direction * factor).r;
        float g = texture2D(tDiffuse, vUv).g;
        float b = texture2D(tDiffuse, vUv - direction * factor).b;
        gl_FragColor = vec4(r, g, b, 1.0);
      } else {
        gl_FragColor = texture2D(tDiffuse, vUv);
      }
    }
  `,
};

export const RAINBOW_SHADER = {
  name: 'RainbowShader',
  uniforms: {
    tDiffuse: { value: null },
    intensity: { value: 0.0 },
    time: { value: 0.0 },
    aspectRatio: { value: 1.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float intensity;
    uniform float time;
    uniform float aspectRatio;
    varying vec2 vUv;

    // Hue to RGB — perceptually accurate spectral spread
    vec3 hue2rgb(float h) {
      h = fract(h);
      float r = abs(h * 6.0 - 3.0) - 1.0;
      float g = 2.0 - abs(h * 6.0 - 2.0);
      float b = 2.0 - abs(h * 6.0 - 4.0);
      return clamp(vec3(r, g, b), 0.0, 1.0);
    }

    void main() {
      vec4 base = texture2D(tDiffuse, vUv);

      if (intensity < 0.005) {
        gl_FragColor = base;
        return;
      }

      // Arc center: slightly below screen center — where waterfall spray collects
      vec2 arcCenter = vec2(0.5, 0.52);
      vec2 delta = (vUv - arcCenter) * vec2(aspectRatio, 1.0);
      float dist = length(delta);

      float inner = 0.20;
      float outer = 0.37;
      float band = smoothstep(inner - 0.03, inner, dist)
                 * smoothstep(outer + 0.03, outer, dist);

      // Show only the upper arc (above the center in UV space = lower delta.y)
      float arcMask = smoothstep(0.06, -0.04, delta.y / max(dist, 0.001));

      // t = 0 at inner (violet), 1 at outer (red) — matches real rainbow
      float t = clamp((dist - inner) / max(outer - inner, 0.001), 0.0, 1.0);
      float hue = (1.0 - t) * 0.75; // 0.75 = violet, 0.0 = red
      vec3 spectral = hue2rgb(hue);

      // Gentle shimmer to mimic moving mist diffraction
      float shimmer = 0.8 + sin(time * 2.5 + dist * 24.0) * 0.2;

      float rainbow = band * arcMask * shimmer * intensity * 0.28;
      gl_FragColor = vec4(base.rgb + spectral * rainbow, base.a);
    }
  `,
};

const _scaledSceneRect = new THREE.Vector4();
const _previousSceneViewport = new THREE.Vector4();
const _previousSceneScissor = new THREE.Vector4();

export class GodRaysPass extends Pass {
  material: THREE.ShaderMaterial;

  fsQuad: FullScreenQuad;

  /** The scene pass's depth texture this frame (`SceneRenderPass.depthTexture`). */
  private readonly sceneDepth: () => THREE.Texture | null;
  renderScale = 1;

  constructor(sceneDepth: () => THREE.Texture | null) {
    super();
    this.sceneDepth = sceneDepth;
    this.material = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(GOD_RAYS_SHADER.uniforms),
      vertexShader: GOD_RAYS_SHADER.vertexShader,
      fragmentShader: GOD_RAYS_SHADER.fragmentShader,
      // The shader outputs scene + rays itself; blending onto writeBuffer would
      // add the rays to whatever stale image that target still holds.
      blending: THREE.NoBlending,
      depthWrite: false,
      depthTest: false,
    });
    this.fsQuad = new FullScreenQuad(this.material);
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    this.material.uniforms['tDiffuse'].value = readBuffer.texture;
    this.material.uniforms['tDepth'].value = this.sceneDepth() ?? readBuffer.depthTexture ?? readBuffer.texture;
    const depthTexel = this.material.uniforms['depthTexel'].value as THREE.Vector2;
    depthTexel.set(1 / readBuffer.width, 1 / readBuffer.height);
    const depthUvMax = this.material.uniforms['depthUvMax'].value as THREE.Vector2;
    depthUvMax.set(
      Math.max(0.5, Math.floor(readBuffer.width * this.renderScale) - 0.5) / readBuffer.width,
      Math.max(0.5, Math.floor(readBuffer.height * this.renderScale) - 0.5) / readBuffer.height,
    );
    this.material.uniforms['renderScale'].value = this.renderScale;

    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
      this.fsQuad.render(renderer);
      return;
    }

    renderer.setRenderTarget(writeBuffer);
    if (this.clear) renderer.clear();
    this.fsQuad.render(renderer);
  }

  override dispose() {
    this.material.dispose();
    this.fsQuad.dispose();
  }
}

/** Restores the full-resolution image after the scene has rendered at scale. */
export class RenderScaleUpscalePass extends Pass {
  private readonly material = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      renderScale: { value: 1 },
      texelSize: { value: new THREE.Vector2(1, 1) },
      activeUvMax: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float renderScale;
      uniform vec2 texelSize;
      uniform vec2 activeUvMax;
      varying vec2 vUv;
      void main() {
        vec2 halfTexel = texelSize * 0.5;
        vec2 maxUv = max(halfTexel, activeUvMax);
        vec2 uv = clamp(vUv * renderScale, halfTexel, maxUv);
        gl_FragColor = texture2D(tDiffuse, uv);
      }
    `,
    depthWrite: false,
    depthTest: false,
  });
  private readonly fsQuad = new FullScreenQuad(this.material);
  renderScale = 1;
  activeUvMax = new THREE.Vector2(1, 1);

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    this.material.uniforms['tDiffuse'].value = readBuffer.texture;
    this.material.uniforms['renderScale'].value = this.renderScale;
    this.material.uniforms['texelSize'].value.set(1 / readBuffer.width, 1 / readBuffer.height);
    this.activeUvMax.set(
      Math.max(0.5, Math.floor(readBuffer.width * this.renderScale) - 0.5) / readBuffer.width,
      Math.max(0.5, Math.floor(readBuffer.height * this.renderScale) - 0.5) / readBuffer.height,
    );
    this.material.uniforms['activeUvMax'].value.copy(this.activeUvMax);
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.fsQuad.render(renderer);
  }

  override dispose() {
    this.material.dispose();
    this.fsQuad.dispose();
  }
}

/**
 * The scene pass, and the frame's one shadow-map update. It is the first
 * effect, so three's output skips its own scene render and this pass draws
 * into the output's scene target (`readBuffer`, three's `WebGLOutput` target A:
 * HalfFloat colour + 24-bit depth texture).
 *
 * - **MSAA lives here, on the one target that needs it.** `samples` is set on
 *   target A from the latched AA tier before the draw; every later target stays
 *   single-sampled (#519 B.5). three reallocates the target on its next bind.
 * - **Shadows once.** three's `render()` updates the shadow maps *before* it
 *   hands the scene to this pass (r185 `WebGLRenderer.render`: `shadowMap.render`,
 *   then `skipSceneRender` when the output has a render pass), so this pass and
 *   every later one that re-renders the scene (SSAOPass's normal pass) run with
 *   `autoUpdate` off. Switching it off only after this pass's draw rendered every
 *   shadow caster twice a frame (#595 B.3). The driver's `render()` restores it.
 * - **Scene depth for the passes after it.** `depthTexture` is published so god
 *   rays sample the depth this frame wrote, whichever buffer they read colour from.
 */
export class SceneRenderPass extends RenderPass {
  /** MSAA sample count for the scene target, from the driver's AA latch. */
  samples = 0;

  depthTexture: THREE.DepthTexture | null = null;
  renderScale = 1;

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean,
  ) {
    // The enclosing render() has already drawn this frame's shadow maps.
    renderer.shadowMap.autoUpdate = false;
    if (readBuffer.samples !== this.samples) {
      readBuffer.samples = this.samples;
      readBuffer.dispose();
    }
    this.depthTexture = readBuffer.depthTexture;
    _previousSceneViewport.copy(readBuffer.viewport);
    _previousSceneScissor.copy(readBuffer.scissor);
    const previousScissorTest = readBuffer.scissorTest;
    const rect = renderScaleViewport(
      readBuffer.width,
      readBuffer.height,
      this.renderScale,
      _scaledSceneRect,
      'render-target-pixels',
    );
    readBuffer.viewport.set(rect.x, rect.y, rect.width, rect.height);
    readBuffer.scissor.set(rect.x, rect.y, rect.width, rect.height);
    readBuffer.scissorTest = true;
    try {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    } finally {
      readBuffer.viewport.copy(_previousSceneViewport);
      readBuffer.scissor.copy(_previousSceneScissor);
      readBuffer.scissorTest = previousScissorTest;
    }
  }
}

/**
 * The display transform (tone map + sRGB), *inside* the chain — only while the
 * AA tier is SMAA, whose edge detection is tuned for display-referred input.
 * three's output then has to be the identity: the driver renders with
 * `toneMapping = NoToneMapping` and a linear `outputColorSpace`, and this pass
 * puts the real grade back for its own draw. A wrapper, not an `OutputPass` in
 * the list: three warns on `isOutputPass` in `setEffects`.
 */
export class DisplayTransformPass extends Pass {
  private readonly output = new OutputPass();

  grade: { toneMapping: THREE.ToneMapping; outputColorSpace: string } = {
    toneMapping: THREE.NoToneMapping,
    outputColorSpace: THREE.LinearSRGBColorSpace,
  };

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean,
  ) {
    const toneMapping = renderer.toneMapping;
    const outputColorSpace = renderer.outputColorSpace;
    renderer.toneMapping = this.grade.toneMapping;
    renderer.outputColorSpace = this.grade.outputColorSpace as THREE.ColorSpace;
    try {
      this.output.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    } finally {
      renderer.toneMapping = toneMapping;
      renderer.outputColorSpace = outputColorSpace;
    }
  }

  override dispose() {
    this.output.dispose();
  }
}
