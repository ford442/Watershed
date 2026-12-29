/**
 * postEffects — the per-pixel half of the post graph: god rays, Photo mode's
 * depth of field, and the grade (saturation, chromatic split, vignette,
 * waterfall rainbow). Everything here goes inert through its uniforms.
 */
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  clamp,
  type convertToTexture,
  cos,
  dot,
  float,
  floor,
  fract,
  int,
  length,
  max,
  mix,
  normalize,
  perspectiveDepthToViewZ,
  screenUV,
  sin,
  smoothstep,
  sqrt,
  step,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { TextureNode } from 'three/webgpu';
import type { FloatNode, Vec2Node, Vec4Node } from '../../materials/tsl/nodeTypes';
import { GOD_RAY_MAX_SAMPLES, type PostUniforms } from './postUniforms';

/** Taps of Photo mode's depth-of-field disc blur (a golden-angle spiral). */
const DOF_TAPS = 14;
/** Largest blur radius, as a fraction of the frame height. */
const DOF_MAX_RADIUS = 0.022;

/**
 * The scene's colour at screen `uv`. `sceneUv` is the same point in the scene
 * pass's own target, where the render-scale valve fills only a corner: the raw
 * pass reads there, the temporal resolve (always full size) at `uv`.
 */
export type SceneSampler = (uv: Vec2Node, sceneUv: Vec2Node) => Vec4Node;

export function createPostEffects(u: PostUniforms, sceneDepthTexture: TextureNode) {
  // ── God rays: radial march toward the sun, gated by depth edges and mist noise ──
  // Control flow stays uniform (loop bound + break come from uniforms; the
  // off-screen early-out is a mask, not a break) so WGSL accepts the texture
  // samples inside the loop.
  const hash = Fn(([p]: [Vec2Node]) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453)));
  const valueNoise = Fn(([p]: [Vec2Node]) => {
    const i = floor(p);
    const f = fract(p).toVar();
    f.assign(f.mul(f).mul(float(3.0).sub(f.mul(2.0))));
    return mix(
      mix(hash(i), hash(i.add(vec2(1, 0))), f.x),
      mix(hash(i.add(vec2(0, 1))), hash(i.add(vec2(1, 1))), f.x),
      f.y,
    );
  });

  const godRays = (sceneAt: SceneSampler) => Fn(() => {
    const result = vec3(0).toVar();
    If(u.godRaysIntensity.greaterThan(0), () => {
      const uv = screenUV;
      const delta = u.sunScreenPosition.sub(uv);
      const dist = length(delta);
      const direction = normalize(delta.add(vec2(1e-6, 0)));
      const currentDepthUv = clamp(
        uv.mul(u.renderScale),
        u.depthTexel.mul(0.5),
        u.depthUvMax,
      );
      const currentDepth = sceneDepthTexture.sample(currentDepthUv).r;
      const samplesF = max(float(u.samples), 1.0);
      const sampleDist = u.rayLength.div(samplesF);
      const samplePos = vec2(uv).toVar();
      const sampleWeight = float(1).toVar();
      const inside = float(1).toVar();
      const illumination = float(0).toVar();

      Loop({ start: int(0), end: int(GOD_RAY_MAX_SAMPLES), type: 'int', condition: '<' }, ({ i }) => {
        If(i.greaterThanEqual(u.samples), () => {
          Break();
        });
        samplePos.addAssign(direction.mul(sampleDist));
        inside.mulAssign(
          step(0.0, samplePos.x).mul(step(samplePos.x, 1.0)).mul(step(0.0, samplePos.y)).mul(step(samplePos.y, 1.0)),
        );
        const sampleUv = clamp(samplePos, 0.0, 1.0);
        const scaledSampleUv = clamp(
          sampleUv.mul(u.renderScale),
          u.depthTexel.mul(0.5),
          u.depthUvMax,
        );
        const luminance = dot(sceneAt(sampleUv, scaledSampleUv).rgb, vec3(0.299, 0.587, 0.114));
        const sampleDepth = sceneDepthTexture.sample(scaledSampleUv).r;
        const t = u.time;
        const mistNoise = valueNoise(sampleUv.mul(8.0).add(vec2(t.mul(0.02), t.mul(-0.01)))).mul(0.5).add(0.5);
        const depthDelta = abs(sampleDepth.sub(currentDepth));
        const edgeAttenuation = float(1).sub(smoothstep(0.008, 0.085, depthDelta).mul(u.wallOcclusion));
        const mistDensity = u.density.mul(mistNoise).mul(edgeAttenuation);
        illumination.addAssign(luminance.mul(sampleWeight).mul(mistDensity).mul(inside));
        sampleWeight.mulAssign(u.decay);
      });

      const lit = clamp(illumination.mul(u.exposure.div(samplesF)), 0.0, 1.0);
      const sunFade = smoothstep(1.0, 0.15, dist);
      // The rays blend additively (src + dst), so the composite
      // contribution is rayColor itself.
      result.assign(u.sunColor.mul(lit).mul(u.godRaysIntensity).mul(sunFade).mul(step(0.0005, dist)));
    });
    return result;
  })();

  // ── Photo mode depth of field: a disc blur whose radius follows |depth − focus| ──
  // Inert (one uniform branch) unless Photo mode raises `dofAmount`. Samples the
  // scene colour, so AO / bloom / grading apply on top of the blur.
  const depthOfField = (scene: Vec4Node, sceneAt: SceneSampler) => Fn(([base]: [Vec4Node]) => {
    const out = vec4(base).toVar();
    If(u.dofAmount.greaterThan(0), () => {
      const uv = screenUV;
      const depthUv = clamp(uv.mul(u.renderScale), u.depthTexel.mul(0.5), u.depthUvMax);
      const viewZ = perspectiveDepthToViewZ(sceneDepthTexture.sample(depthUv).r, u.cameraNear, u.cameraFar).negate();
      const coc = clamp(abs(viewZ.sub(u.dofFocus)).div(max(viewZ, 0.1)).mul(u.dofAmount), 0.0, 1.0);
      const radius = coc.mul(DOF_MAX_RADIUS);
      const acc = vec3(0).toVar();
      Loop({ start: int(0), end: int(DOF_TAPS), type: 'int', condition: '<' }, ({ i }) => {
        const f = float(i).add(0.5).div(float(DOF_TAPS));
        const angle = float(i).mul(2.39996323);
        const offset = vec2(cos(angle), sin(angle)).mul(sqrt(f)).mul(radius).mul(vec2(float(1.0).div(max(u.aspectRatio, 0.1)), 1.0));
        const at = uv.add(offset);
        const tapUv = clamp(at.mul(u.renderScale), u.depthTexel.mul(0.5), u.depthUvMax);
        acc.addAssign(sceneAt(at, tapUv).rgb);
      });
      const blurred = acc.div(float(DOF_TAPS));
      out.assign(vec4(mix(base.rgb, blurred, smoothstep(0.02, 0.2, coc)), base.a));
    });
    return out;
  })(scene);

  // ── Per-pixel grading (always in the graph; inert at neutral uniforms) ────
  // Hue / saturation with hue = 0 (the only value the stack uses).
  const hueSaturation = Fn(([color]: [Vec4Node]) => {
    const rgb = color.rgb.toVar();
    const average = rgb.r.add(rgb.g).add(rgb.b).div(3.0);
    const sat = u.saturation;
    If(sat.greaterThan(0.0), () => {
      rgb.addAssign(average.sub(rgb).mul(float(1.0).sub(float(1.0).div(float(1.001).sub(sat)))));
    }).Else(() => {
      rgb.addAssign(average.sub(rgb).mul(sat.negate()));
    });
    return vec4(rgb, color.a);
  });

  // Chromatic aberration: radial RGB split, strongest at the centre.
  const chromatic = Fn(([tex]: [ReturnType<typeof convertToTexture>]) => {
    const uv = screenUV;
    const delta = uv.sub(u.chromaticCenter);
    const dist = length(delta);
    const direction = normalize(delta.add(vec2(1e-6, 0)));
    const factor = float(1.0).sub(dist.div(u.chromaticRadius)).mul(u.chromaticAmount).max(0.0);
    const r = tex.sample(uv.add(direction.mul(factor))).r;
    const g = tex.sample(uv).g;
    const b = tex.sample(uv.sub(direction.mul(factor))).b;
    return vec4(r, g, b, 1.0);
  });

  // Vignette.
  const vignette = Fn(([color]: [Vec4Node]) => {
    const v = screenUV.sub(0.5).mul(u.vignetteOffset);
    const graded = mix(color.rgb, vec3(float(1.0).sub(u.vignetteDarkness)), dot(v, v));
    return vec4(mix(color.rgb, graded, u.vignetteEnabled), color.a);
  });

  // Waterfall-mist prismatic arc.
  const hue2rgb = Fn(([hIn]: [FloatNode]) => {
    const h = fract(hIn);
    const r = abs(h.mul(6.0).sub(3.0)).sub(1.0);
    const g = float(2.0).sub(abs(h.mul(6.0).sub(2.0)));
    const b = float(2.0).sub(abs(h.mul(6.0).sub(4.0)));
    return clamp(vec3(r, g, b), 0.0, 1.0);
  });
  const rainbow = Fn(([color]: [Vec4Node]) => {
    const out = vec4(color).toVar();
    If(u.rainbowIntensity.greaterThanEqual(0.005), () => {
      // The arc is authored in bottom-left UV; screenUV is top-left.
      const uv = vec2(screenUV.x, float(1.0).sub(screenUV.y));
      const delta = uv.sub(vec2(0.5, 0.52)).mul(vec2(u.aspectRatio, 1.0));
      const dist = length(delta);
      const inner = float(0.2);
      const outer = float(0.37);
      const band = smoothstep(inner.sub(0.03), inner, dist).mul(smoothstep(outer.add(0.03), outer, dist));
      const arcMask = smoothstep(0.06, -0.04, delta.y.div(max(dist, 0.001)));
      const t = clamp(dist.sub(inner).div(max(outer.sub(inner), 0.001)), 0.0, 1.0);
      const spectral = hue2rgb(float(1.0).sub(t).mul(0.75));
      const shimmer = float(0.8).add(sin(u.time.mul(2.5).add(dist.mul(24.0))).mul(0.2));
      const amount = band.mul(arcMask).mul(shimmer).mul(u.rainbowIntensity).mul(0.28);
      out.assign(vec4(color.rgb.add(spectral.mul(amount)), color.a));
    });
    return out;
  });

  return { godRays, depthOfField, hueSaturation, chromatic, vignette, rainbow };
}
