import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, PointsNodeMaterial } from 'three/webgpu';
import {
  Discard,
  Fn,
  attribute,
  clamp,
  dot,
  float,
  length,
  mix,
  normalize,
  normalViewGeometry,
  output,
  positionWorld,
  pow,
  sin,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { fbm5 } from '../tsl/noise';
import { particleCenter, placePointSprite, viewDepth } from '../tsl/pointSprites';

export interface CloudUniformInit {
  time?: number;
  opacity: number;
  sunsetBlend: number;
  overcastBlend: number;
  cloudColorA: THREE.Color;
  cloudColorB: THREE.Color;
  sunDir2D: THREE.Vector3;
}

export function createCloudNodeMaterial(init: CloudUniformInit): MeshBasicNodeMaterial {
  const time = uniform(init.time ?? 0);
  const opacity = uniform(init.opacity);
  const sunsetBlend = uniform(init.sunsetBlend);
  const overcastBlend = uniform(init.overcastBlend);
  const cloudColorA = uniform(init.cloudColorA.clone());
  const cloudColorB = uniform(init.cloudColorB.clone());
  const sunDir2D = uniform(init.sunDir2D.clone());

  const colorNode = Fn(() => {
    const scrolled = uv().mul(2.8).add(vec2(time.mul(0.003), time.mul(0.0018)));
    const n = fbm5(scrolled);
    const cloud = smoothstep(float(0.52), float(0.8), n);
    const nSun = fbm5(scrolled.add(vec2(sunDir2D.x, sunDir2D.z).mul(0.18)));
    const cloudSun = smoothstep(float(0.52), float(0.8), nSun);
    const litFactor = clamp(float(0.5).add(cloud.sub(cloudSun).mul(1.6)), 0, 1);
    const cloudColor = mix(cloudColorA, cloudColorB, sunsetBlend);
    const shadowColor = cloudColor.mul(0.55);
    const highlightColor = mix(cloudColor, vec3(1.0, 0.98, 0.92), 0.55);
    const litColor = mix(shadowColor, highlightColor, litFactor);
    const overcast = mix(litColor, vec3(0.55, 0.57, 0.6), overcastBlend.mul(0.85));
    const coverage = mix(cloud, clamp(cloud.add(0.35), 0, 1), overcastBlend);
    return vec4(overcast, coverage.mul(opacity));
  })();

  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    // CLOUD_FRAGMENT is a ShaderMaterial: no fog (node materials default to it).
    fog: false,
  });
  material.colorNode = colorNode;
  material.userData['uniforms'] = {
    time,
    opacity,
    sunsetBlend,
    overcastBlend,
    cloudColorA,
    cloudColorB,
    sunDir2D,
  };
  material.userData['materialBackend'] = 'tsl';
  return material;
}

export function createStarNodeMaterial(init: { uTime?: number; uOpacity: number }): PointsNodeMaterial {
  const uTime = uniform(init.uTime ?? 0);
  const uOpacity = uniform(init.uOpacity);
  const aSize = attribute<'float'>('aSize', 'float');
  const aPhase = attribute<'float'>('aPhase', 'float');
  const aSpeed = attribute<'float'>('aSpeed', 'float');
  const twinkle = float(0.55).add(sin(uTime.mul(aSpeed).add(aPhase)).mul(0.45));
  const vertexColor = attribute<'vec3'>('color', 'vec3');

  const material = new PointsNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexColors: true,
    // STAR_FRAGMENT is a ShaderMaterial: no fog. The stars sit at 150–280 m,
    // past the run fog's far plane — fogged, the node path drew none.
    fog: false,
  });
  // STAR_VERTEX: gl_PointSize = aSize * twinkle * (300 / -mvPosition.z), drawn
  // as point sprites on the instanced quad (materials/particles.ts).
  const center = particleCenter();
  placePointSprite(material, center, aSize.mul(twinkle).mul(float(300).div(viewDepth(center))));
  material.colorNode = Fn(() => {
    const d = length(uv().sub(0.5));
    const core = smoothstep(float(0.5), float(0.0), d);
    Discard(core.lessThanEqual(0.001));
    return vec4(vertexColor, core.mul(twinkle).mul(uOpacity));
  })();
  material.userData['uniforms'] = { uTime, uOpacity };
  material.userData['materialBackend'] = 'tsl';
  return material;
}

export function createMoonNodeMaterial(phase: number): MeshStandardNodeMaterial {
  const uPhase = uniform(phase);
  const material = new MeshStandardNodeMaterial({
    color: '#cfd6e2',
    emissive: '#3a4252',
    emissiveIntensity: 0.4,
    roughness: 0.95,
    metalness: 0.0,
    transparent: true,
    opacity: 0,
  });
  // The GLSL host scales the final fragment (lit, fogged; linear on the HDR
  // output buffer) by a terminator on the view-space normal's x, just before
  // dithering — so the twin scales `output`, not the albedo.
  const terminator = smoothstep(float(-0.15), float(0.15), normalViewGeometry.x.sub(uPhase.sub(0.5).mul(2.0)));
  material.outputNode = vec4(output.rgb.mul(mix(float(0.18), float(1.0), terminator)), output.a);
  material.userData['uniforms'] = { uPhase };
  material.userData['materialBackend'] = 'tsl';
  return material;
}

export interface SkyDomeInit {
  zenithColor: THREE.Color;
  horizonColor: THREE.Color;
  sunColor: THREE.Color;
  sunDir: THREE.Vector3;
}

export function createSkyDomeNodeMaterial(init: SkyDomeInit): MeshBasicNodeMaterial {
  const zenithColor = uniform(init.zenithColor.clone());
  const horizonColor = uniform(init.horizonColor.clone());
  const sunColor = uniform(init.sunColor.clone());
  const sunDir = uniform(init.sunDir.clone());

  // SKY_DOME_FRAGMENT is a ShaderMaterial: no fog.
  const material = new MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  material.colorNode = Fn(() => {
    const dir = normalize(positionWorld);
    const h = clamp(dir.y.mul(0.5).add(0.5), 0, 1);
    const col = mix(horizonColor, zenithColor, h);
    const sun = pow(clamp(dot(dir, normalize(sunDir)), 0, 1), 32);
    return col.add(sunColor.mul(sun).mul(0.65));
  })();
  material.userData['uniforms'] = { zenithColor, horizonColor, sunColor, sunDir };
  material.userData['materialBackend'] = 'tsl';
  return material;
}
