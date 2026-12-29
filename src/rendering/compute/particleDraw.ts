/**
 * particleDraw.ts — drawing a GPU particle field (#595 A.1).
 *
 * A field (`particleCompute.ts`) is drawn as one instanced draw: a base mesh
 * (box, plane, or the sprite quad) repeated `capacity` times, its per-instance
 * transform read from the field's storage planes as instanced attributes. Dead
 * slots draw at size 0, as the CPU paths' hidden instances always did.
 *
 * The materials keep the CPU hosts' looks: the splash / foam cubes' pop-in
 * then shrink, the mist crown's half fade, the waterfall's lit tumbling
 * planes, the pillar dust's shrink, and the rain splash point sprite.
 */
import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, PointsNodeMaterial } from 'three/webgpu';
import { setMotionReactive } from '../../materials/tsl/motionReactive';
import type { Node } from 'three/webgpu';
import {
  Discard,
  Fn,
  cos,
  float,
  length,
  max,
  normalLocal,
  positionLocal,
  sin,
  smoothstep,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { createSpriteQuadGeometry } from '../../materials/particles';
import { placePointSprite, viewDepth } from '../../materials/tsl/pointSprites';
import type { ParticleFieldPlanes } from './particleCompute';

/** Per-instance values a draw material reads (vertex stage). */
interface InstanceNodes {
  center: Node<'vec3'>;
  /** age / maxLife, 0 → 1. */
  life01: Node<'float'>;
  size: Node<'float'>;
  rotation: Node<'float'>;
  /** Drawn vertical bob (foam), already evaluated at the particle's age. */
  bobY: Node<'float'>;
  /** 1 alive, 0 dead. */
  alive: Node<'float'>;
}

function instanceNodes(field: ParticleFieldPlanes): InstanceNodes {
  const posAge = field.posAge.toAttribute();
  const velLife = field.velLife.toAttribute();
  const look = field.look.toAttribute();
  const age = posAge.w;
  return {
    center: posAge.xyz,
    life01: age.div(max(velLife.w, 1e-4)).clamp(0, 1),
    size: look.x,
    rotation: look.y,
    bobY: look.w.mul(sin(age.mul(3))),
    alive: age.greaterThanEqual(0).select(float(1), float(0)),
  };
}

export type SpinAxis = 'x' | 'y' | 'z';

function rotateAbout(p: Node<'vec3'>, axis: SpinAxis, angle: Node<'float'>): Node<'vec3'> {
  const c = cos(angle);
  const s = sin(angle);
  if (axis === 'x') return vec3(p.x, p.y.mul(c).sub(p.z.mul(s)), p.y.mul(s).add(p.z.mul(c)));
  if (axis === 'y') return vec3(p.x.mul(c).add(p.z.mul(s)), p.y, p.z.mul(c).sub(p.x.mul(s)));
  return vec3(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c)), p.z);
}

/**
 * Size over life, as the CPU hosts drew it:
 * - `popShrink` — splash / foam: grows over the first 10 %, then shrinks to 0;
 * - `shrink` — pillar dust: the remaining life;
 * - `halfFade` — raft mist: from 1 to ½;
 * - `constant` — waterfall droplets (they never age out).
 */
export type SizeOverLife = 'popShrink' | 'shrink' | 'halfFade' | 'constant';

function sizeCurve(curve: SizeOverLife, life01: Node<'float'>): Node<'float'> {
  switch (curve) {
    case 'popShrink':
      return life01.lessThan(0.1).select(life01.div(0.1), float(1).sub(life01));
    case 'shrink':
      return float(1).sub(life01);
    case 'halfFade':
      return float(1).sub(life01.mul(0.5));
    default:
      return float(1);
  }
}

/** Share of the current frame temporal AA takes on a GPU particle, opaque debris included. */
const PARTICLE_REACTIVE = 0.7;

export interface ComputeMeshMaterialOptions {
  /** `standard` lights the particles (the waterfall); `basic` is unlit. */
  shading: 'basic' | 'standard';
  parameters: THREE.MeshStandardMaterialParameters;
  /** The axis the particle's `rotation` turns it about; null = never turns. */
  spinAxis: SpinAxis | null;
  sizeOverLife: SizeOverLife;
}

export type ComputeMeshMaterial = (MeshBasicNodeMaterial | MeshStandardNodeMaterial) & {
  userData: { uniforms: { sizeScale: { value: number } } };
};

/**
 * A mesh material that places one instance per field slot. `userData.uniforms.
 * sizeScale` multiplies every particle (the waterfall's fade); colour and
 * opacity stay the material's own properties, live as on any material.
 */
export function createComputeMeshMaterial(
  field: ParticleFieldPlanes,
  options: ComputeMeshMaterialOptions,
): ComputeMeshMaterial {
  const sizeScale = uniform(1);
  const material =
    options.shading === 'standard'
      ? new MeshStandardNodeMaterial(options.parameters)
      : new MeshBasicNodeMaterial(options.parameters as THREE.MeshBasicMaterialParameters);
  const { spinAxis } = options;
  material.positionNode = Fn(() => {
    const inst = instanceNodes(field);
    const scale = inst.size.mul(sizeCurve(options.sizeOverLife, inst.life01)).mul(sizeScale).mul(inst.alive);
    const local = positionLocal.mul(scale);
    if (spinAxis === null) return local.add(inst.center).add(vec3(0, inst.bobY, 0));
    if (options.shading === 'standard') normalLocal.assign(rotateAbout(normalLocal, spinAxis, inst.rotation));
    return rotateAbout(local, spinAxis, inst.rotation).add(inst.center).add(vec3(0, inst.bobY, 0));
  })();
  material.userData['uniforms'] = { sizeScale };
  // Every particle moves on its own; the draw's object matrix knows none of it (#669 A).
  setMotionReactive(material, PARTICLE_REACTIVE);
  return material as ComputeMeshMaterial;
}

/**
 * `base` repeated once per field slot. The base geometry's attributes are
 * shared, not copied; dispose the returned geometry, not the base.
 */
export function createFieldGeometry(base: THREE.BufferGeometry, capacity: number): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = base.index;
  for (const [name, attribute] of Object.entries(base.attributes)) geometry.setAttribute(name, attribute);
  geometry.instanceCount = capacity;
  return geometry;
}

/** One draw of `field` with `material`: a never-culled mesh (particles span the view). */
export function createFieldMesh(geometry: THREE.InstancedBufferGeometry, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

export type ComputeRainSplashMaterial = PointsNodeMaterial & {
  userData: { uniforms: { globalAlpha: { value: number } } };
};

/**
 * The rain-splash layer of `WeatherNodeMaterial` (`kind: 'splash'`) over a
 * field instead of spawn-time attributes: a point sprite `size · 250 / depth`
 * pixels across, shrinking to half and fading out over its life. The rise
 * (`life · 0.4` on the attribute-driven layer) is the particle's own upward velocity.
 */
export function createComputeRainSplashMaterial(field: ParticleFieldPlanes): ComputeRainSplashMaterial {
  const globalAlpha = uniform(0);
  const material = new PointsNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const inst = instanceNodes(field);
  placePointSprite(
    material,
    inst.center,
    inst.size.mul(float(250).div(viewDepth(inst.center))).mul(float(1).sub(inst.life01.mul(0.5))).mul(inst.alive),
  );
  const vertexAlpha = varying(float(1).sub(inst.life01).mul(inst.alive));
  material.colorNode = Fn(() => {
    const d = length(uv().sub(vec2(0.5)));
    const a = float(1).sub(smoothstep(float(0), float(0.45), d));
    Discard(a.lessThan(0.05));
    return vec4(vec3(0.9, 0.95, 1.0), a.mul(vertexAlpha).mul(globalAlpha));
  })();
  material.userData['uniforms'] = { globalAlpha };
  return material as ComputeRainSplashMaterial;
}

/** The sprite quad repeated once per field slot (`materials/particles.ts`). */
export function createFieldSpriteGeometry(capacity: number): THREE.InstancedBufferGeometry {
  return createSpriteQuadGeometry(capacity);
}

export type ComputeWeatherDropMaterial = PointsNodeMaterial & {
  userData: { uniforms: { globalAlpha: { value: number } } };
};

/**
 * Rain drops and snow flakes from a field (#595 C, B.2): the point sprites of
 * `WeatherNodeMaterial`'s rain / snow layers — a streak (additive) or a soft
 * flake (normal blending), `size · 300 / depth` pixels across — at the
 * particle's integrated position instead of a time-wrapped column. A drop
 * fades in over the first 12 % of its life and out over the last 15 %, so
 * the column has no popping edge.
 */
export function createComputeWeatherDropMaterial(
  field: ParticleFieldPlanes,
  kind: 'rain' | 'snow',
): ComputeWeatherDropMaterial {
  const globalAlpha = uniform(0);
  const material = new PointsNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: kind === 'snow' ? THREE.NormalBlending : THREE.AdditiveBlending,
    fog: false,
  });
  const inst = instanceNodes(field);
  const center = inst.center.add(vec3(0, inst.bobY, 0));
  placePointSprite(material, center, inst.size.mul(float(300).div(viewDepth(center))).mul(inst.alive));
  const fade = smoothstep(float(0), float(0.12), inst.life01).mul(float(1).sub(smoothstep(float(0.85), float(1), inst.life01)));
  const vertexAlpha = varying(fade.mul(inst.alive));
  material.colorNode = Fn(() => {
    const p = uv().sub(vec2(0.5));
    // Rain: a thin vertical streak, ~12 % of the sprite across (x), its full height down it (y).
    const a =
      kind === 'rain'
        ? float(1).sub(smoothstep(float(0), float(0.5), p.x.abs().mul(6).add(p.y.abs().mul(0.15))))
        : float(1).sub(smoothstep(float(0.2), float(0.5), length(p)));
    Discard(a.lessThan(0.05));
    const tint = kind === 'snow' ? vec3(0.95, 0.98, 1.0) : vec3(0.75, 0.8, 0.9);
    return vec4(tint, a.mul(vertexAlpha).mul(globalAlpha));
  })();
  material.userData['uniforms'] = { globalAlpha };
  return material as ComputeWeatherDropMaterial;
}
