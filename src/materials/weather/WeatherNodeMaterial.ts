import * as THREE from 'three';
import { PointsNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Discard,
  Fn,
  attribute,
  clamp,
  float,
  length,
  mod,
  smoothstep,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { particleCenter, placePointSprite, viewDepth } from '../tsl/pointSprites';

// Identity at runtime; generic so each uniform keeps its real node type.
const nd = <T extends { value: unknown }>(u: T): T => u;

export type WeatherKind = 'rain' | 'snow' | 'splash';

export interface WeatherParticleInit {
  kind: WeatherKind;
  time?: number;
  fallSpeed?: number;
  windX?: number;
  windZ?: number;
  cameraPos?: THREE.Vector3;
  globalAlpha?: number;
}

/**
 * The three weather layers: rain and snow fall through a 30 m column over `cameraPos`, drift with
 * the wind, wrap around the camera on a 50 × 60 m footprint and fade out at the
 * ground; splashes rise and shrink over their life. Drawn as point sprites on
 * the instanced quad (`materials/particles.ts`) — a `THREE.Points` draws one
 * pixel per particle on the node backends.
 * @public
 */
export function createWeatherParticleNodeMaterial(init: WeatherParticleInit): PointsNodeMaterial {
  const time = uniform(init.time ?? 0);
  const fallSpeed = uniform(init.fallSpeed ?? 1);
  const windX = uniform(init.windX ?? 0);
  const windZ = uniform(init.windZ ?? 0);
  const cameraPos = uniform(init.cameraPos?.clone() ?? new THREE.Vector3());
  const globalAlpha = uniform(init.globalAlpha ?? 0);

  const material = new PointsNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: init.kind === 'snow' ? THREE.NormalBlending : THREE.AdditiveBlending,
    // Weather layers draw through the fog rather than fading into it.
    fog: false,
  });

  // The per-particle alpha: the ground fade (rain / snow) or the remaining life (splash).
  let vertexAlpha: Node<'float'>;

  if (init.kind === 'splash') {
    const spawnTime = attribute<'float'>('spawnTime', 'float');
    const origin = attribute<'vec3'>('origin', 'vec3');
    const duration = attribute<'float'>('duration', 'float');
    const size = attribute<'float'>('size', 'float');
    const life = clamp(nd(time).sub(spawnTime).div(duration), 0, 1);
    const center = vec3(origin.x, origin.y.add(life.mul(0.4)), origin.z);
    placePointSprite(
      material,
      center,
      size.mul(float(250).div(viewDepth(center))).mul(float(1).sub(life.mul(0.5))),
    );
    vertexAlpha = varying(float(1).sub(life));
  } else {
    const offset = attribute<'float'>('offset', 'float');
    const speedVar = attribute<'float'>('speedVar', 'float');
    const start = particleCenter();
    const cam = nd(cameraPos);
    const fall = mod(nd(time).mul(nd(fallSpeed)).mul(speedVar).add(offset), 1);
    const halfW = float(25);
    const halfL = float(30);
    const driftedX = start.x.add(fall.mul(nd(windX)));
    const driftedZ = start.z.add(fall.mul(nd(windZ)));
    const center = vec3(
      cam.x.add(mod(driftedX.sub(cam.x).add(halfW), halfW.mul(2))).sub(halfW),
      cam.y.add(15).sub(fall.mul(30)),
      cam.z.add(mod(driftedZ.sub(cam.z).add(halfL), halfL.mul(2))).sub(halfL),
    );
    const groundY = cam.y.sub(10);
    placePointSprite(material, center, float(2.5).mul(float(300).div(viewDepth(center))));
    vertexAlpha = varying(smoothstep(groundY, groundY.add(4), center.y));
  }

  material.colorNode = Fn(() => {
    const p = uv().sub(vec2(0.5));
    // Rain is a thin vertical streak: ~12 % of the sprite across (x), its full
    // height down it (y). (The GLSL original weighted the axes the other way
    // round, a horizontal dash as wide as the sprite.)
    const d = init.kind === 'rain' ? p.x.abs().mul(6).add(p.y.abs().mul(0.15)) : length(p);
    const a =
      init.kind === 'rain'
        ? float(1).sub(smoothstep(float(0), float(0.5), d))
        : init.kind === 'snow'
          ? float(1).sub(smoothstep(float(0.2), float(0.5), d))
          : float(1).sub(smoothstep(float(0), float(0.45), d));
    // Discard below 0.05 — on the additive layers that also keeps the
    // quad's faint corners out of the frame.
    Discard(a.lessThan(0.05));
    const tint =
      init.kind === 'snow' ? vec3(0.95, 0.98, 1.0) : init.kind === 'splash' ? vec3(0.9, 0.95, 1.0) : vec3(0.75, 0.8, 0.9);
    return vec4(tint, a.mul(vertexAlpha).mul(nd(globalAlpha)));
  })();

  material.userData['uniforms'] = { time, fallSpeed, windX, windZ, cameraPos, globalAlpha };
  return material;
}
