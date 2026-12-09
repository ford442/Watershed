import { useMemo } from 'react';
import { useFrame, type RootState } from '@react-three/fiber';
import * as THREE from 'three';
import { useBiomeStore, type BiomeStore } from '../../systems/biome/BiomeSystem';
import { SUN_DISTANCE, useSunPosition } from '../../systems/lighting/SunPositionSystem';

import type { BiomeDecorationTransform, WeatherAwareDecorationProps } from './types';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import type { MaterialBackend } from '../../rendering/materialBackend';
import { createParticleGeometry, createParticleObject } from '../../materials/particles';
import { createSunShaftMaterial, createSunShaftMoteMaterial } from '../../materials/vfx/createVfxMaterials';
import { materialUniformBag } from '../../materials/dual/materialUniformBag';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { createRng } from '../../math/random';
import { useGameStore } from '../../systems/GameState';

/** This module's seeded stream (#503 A): draws are reproducible run to run. */
const random = createRng(0xdd9ac591);

const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);
const DUST_SCALE = new THREE.Vector3(0.18, 0.55, 0.18);
const MOTES_PER_SHAFT = 6;
const MAX_DUST_SHAFTS = 24;

// Build a static GPU-driven dust mote field scattered through each shaft's
// cylindrical volume. Motion (rise + drift + twinkle) is computed entirely in
// the vertex shader from per-vertex attributes, so no per-frame CPU work.
const buildDustMotes = (backend: MaterialBackend, transforms: BiomeDecorationTransform[]): THREE.BufferGeometry => {
  const shaftCount = Math.min(transforms.length, MAX_DUST_SHAFTS);
  const total = shaftCount * MOTES_PER_SHAFT;

  const basePositions = new Float32Array(total * 3);
  const heights = new Float32Array(total);
  const radii = new Float32Array(total);
  const phases = new Float32Array(total);
  const speeds = new Float32Array(total);

  const matrix = new THREE.Matrix4();
  const local = new THREE.Vector3();
  const world = new THREE.Vector3();

  for (let s = 0; s < shaftCount; s++) {
    const t = transforms[s];
    matrix.compose(
      t.position,
      new THREE.Quaternion().setFromEuler(t.rotation || new THREE.Euler()),
      t.scale || new THREE.Vector3(1, 1, 1)
    );

    const shaftHeight = 30 * (t.scale?.y ?? 1);

    for (let m = 0; m < MOTES_PER_SHAFT; m++) {
      const idx = s * MOTES_PER_SHAFT + m;
      const a = random() * Math.PI * 2;
      const r = random() * 4; // within the wide base radius (cylinder bottom radius 6)
      const localY = (random() - 0.5) * 30; // cylinder spans -15..15 locally

      local.set(Math.cos(a) * r, localY, Math.sin(a) * r);
      world.copy(local).applyMatrix4(matrix);

      basePositions[idx * 3] = world.x;
      basePositions[idx * 3 + 1] = world.y;
      basePositions[idx * 3 + 2] = world.z;

      heights[idx] = shaftHeight;
      radii[idx] = 0.15 + random() * 0.35;
      phases[idx] = random() * Math.PI * 2;
      speeds[idx] = 0.3 + random() * 0.6;
    }
  }

  return createParticleGeometry(backend, {
    position: new THREE.BufferAttribute(basePositions, 3),
    aHeight: new THREE.BufferAttribute(heights, 1),
    aRadius: new THREE.BufferAttribute(radii, 1),
    aPhase: new THREE.BufferAttribute(phases, 1),
    aSpeed: new THREE.BufferAttribute(speeds, 1),
  });
};

/** 1 under overcast / storm, 0.6 in fog, else 0. */
function overcastBlendFor(weatherType: string): number {
  return weatherType === 'overcast' || weatherType === 'storm' ? 1 : weatherType === 'fog' ? 0.6 : 0;
}

/**
 * The camera-speed streak, per pool material: what each segment's component
 * computed from its own previous camera position and lerped value. Every
 * segment saw the same camera, so one per pool is the same number (a segment
 * mounted mid-run used to ease in from 0 over ~half a second; it now joins at
 * the pool's value).
 */
interface StreakTracker {
  readonly previous: THREE.Vector3;
  /** `clock.elapsedTime` at the last update. */
  at: number;
  value: number;
}
const streaks = new WeakMap<THREE.Material, StreakTracker>();

function updateStreak(material: THREE.Material, state: RootState): number {
  let tracker = streaks.get(material);
  if (!tracker) {
    tracker = { previous: new THREE.Vector3(), at: state.clock.elapsedTime, value: 0 };
    streaks.set(material, tracker);
  }
  // The frame time from elapsedTime. The component called `clock.getDelta()`,
  // which resets R3F's shared clock mid-frame: every caller after the first got
  // ~0 s (a full streak), and the next frame's delta lost the time up to the call.
  const dt = Math.max(0.0001, state.clock.elapsedTime - tracker.at);
  tracker.at = state.clock.elapsedTime;
  const camDelta = state.camera.position.distanceTo(tracker.previous);
  tracker.previous.copy(state.camera.position);
  const targetStreak = THREE.MathUtils.clamp(camDelta / dt / 30, 0, 1);
  tracker.value = THREE.MathUtils.lerp(tracker.value, targetStreak, 0.12);
  return tracker.value;
}

/** Scene-wide inputs a shaft pool reads per frame, captured from the layer that built it. */
interface ShaftSources {
  readonly biomeStore: BiomeStore;
  readonly sunDirection: THREE.Vector3;
  readonly flowSpeed: number;
  readonly shaftOpacity: number;
}
const shaftSources = new WeakMap<THREE.Material, ShaftSources>();

const buildShaftGeometry = () => new THREE.CylinderGeometry(2, 6, 30, 8, 1, true);

function createShaftMaterial(sources: ShaftSources): THREE.Material {
  const material = createSunShaftMaterial(resolveMaterialBackend().backend, {
    flowSpeed: sources.flowSpeed,
    shaftOpacity: sources.shaftOpacity,
    colorBase: new THREE.Color('#fff6d8'),
    warmTint: new THREE.Color('#ffcc88'),
    timeOfDay: sources.biomeStore.getState().timeOfDay,
  });
  shaftSources.set(material, sources);
  return material;
}

/** One volumetric shaft pool per (flow speed, slot canyon) across every segment (#595 B.1); after the water. */
const SHAFT_POOL: PoolSpec = {
  id: 'sun-shaft',
  renderOrder: 1,
  frame: (material, state) => {
    const sources = shaftSources.get(material);
    if (!sources) return;
    const streak = updateStreak(material, state);
    const shaftU = materialUniformBag(material);
    if (!shaftU) return;
    if (shaftU['time']) shaftU['time'].value = state.clock.elapsedTime;
    if (shaftU['flowSpeed']) shaftU['flowSpeed'].value = sources.flowSpeed;
    if (shaftU['shaftOpacity']) shaftU['shaftOpacity'].value = sources.shaftOpacity;
    if (shaftU['timeOfDay']) shaftU['timeOfDay'].value = sources.biomeStore.getState().timeOfDay;
    if (shaftU['speedStreak']) shaftU['speedStreak'].value = streak;
    if (shaftU['sunDirection']?.value instanceof THREE.Vector3) shaftU['sunDirection'].value.copy(sources.sunDirection);
    if (shaftU['overcastBlend']) shaftU['overcastBlend'].value = overcastBlendFor(useGameStore.getState().weather.type);
  },
};

const buildDustGeometry = () => new THREE.PlaneGeometry(0.12, 1.0);

const dustBaseOpacity = new WeakMap<THREE.Material, number>();

function createDustMaterial(isSlotCanyon: boolean): THREE.Material {
  const material = new THREE.MeshBasicMaterial({
    color: '#fff4d0',
    transparent: true,
    opacity: 0.18,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  dustBaseOpacity.set(material, isSlotCanyon ? 0.2 : 0.12);
  return material;
}

/** The dust streak planes, one pool per slot-canyon flag; after the shafts. */
const DUST_POOL: PoolSpec = {
  id: 'sun-shaft-dust',
  renderOrder: 2,
  frame: (material, state) => {
    const base = dustBaseOpacity.get(material);
    if (base === undefined) return;
    const streak = updateStreak(material, state);
    const overcastBlend = overcastBlendFor(useGameStore.getState().weather.type);
    material.opacity = base + streak * 0.18 * (1 - overcastBlend * 0.6);
  },
};

export default function SunShafts({
  transforms,
  flowSpeed = 1.0,
  isSlotCanyon = false,
}: WeatherAwareDecorationProps) {
  const biomeStore = useBiomeStore();
  const { sunDirection } = useSunPosition();
  const weatherType = useGameStore((s) => s.weather.type);

  // The shafts and their dust streaks: one block each in the treadmill-wide pools.
  const { shafts, dust } = useMemo(() => {
    const shaftItems: PooledItem[] = [];
    const dustItems: PooledItem[] = [];
    for (const t of transforms ?? []) {
      const rotation = t.rotation ?? DEFAULT_ROTATION;
      const scale = t.scale ?? DEFAULT_SCALE;
      shaftItems.push({ position: t.position, rotation, scale });
      dustItems.push({ position: t.position, rotation, scale: scale.clone().multiply(DUST_SCALE) });
    }
    return { shafts: shaftItems, dust: dustItems };
  }, [transforms]);

  const materialBackend = useMemo(() => resolveMaterialBackend().backend, []);
  const moteGeometry = useMemo(
    () => (transforms ? buildDustMotes(materialBackend, transforms) : null),
    [materialBackend, transforms],
  );
  const moteMaterial = useMemo(
    () =>
      createSunShaftMoteMaterial(materialBackend, {
        colorBase: new THREE.Color('#fff6d8'),
        opacity: isSlotCanyon ? 0.55 : 0.35,
        flowSpeed,
      }),
    [flowSpeed, isSlotCanyon, materialBackend],
  );
  // Points on GLSL, instanced point sprites on TSL (materials/particles.ts).
  const moteObject = useMemo(() => {
    if (!moteGeometry) return null;
    const object = createParticleObject(moteGeometry, moteMaterial);
    object.renderOrder = 3;
    return object;
  }, [moteGeometry, moteMaterial]);

  // The motes stay per segment (a Points field built from this segment's shafts).
  useFrame((state) => {
    const overcastBlend = overcastBlendFor(weatherType);
    const moteU = materialUniformBag(moteMaterial);
    if (moteU) {
      if (moteU['time']) moteU['time'].value = state.clock.elapsedTime;
      if (moteU['flowSpeed']) moteU['flowSpeed'].value = flowSpeed;
      const sunFacing = THREE.MathUtils.clamp((sunDirection.y * SUN_DISTANCE) / 60, 0.25, 1.0);
      if (moteU['sunFacing']) moteU['sunFacing'].value = sunFacing * (1 - overcastBlend * 0.5);
    }
  }, 0);

  if (!transforms || transforms.length === 0) return null;

  const shaftOpacity = isSlotCanyon ? 0.5 : 0.3;
  return (
    <group>
      <PooledInstances
        spec={SHAFT_POOL}
        variant={`${flowSpeed}|${isSlotCanyon}`}
        geometry={buildShaftGeometry}
        material={() => createShaftMaterial({ biomeStore, sunDirection, flowSpeed, shaftOpacity })}
        items={shafts}
      />
      <PooledInstances
        spec={DUST_POOL}
        variant={String(isSlotCanyon)}
        geometry={buildDustGeometry}
        material={() => createDustMaterial(isSlotCanyon)}
        items={dust}
      />
      {moteObject && <primitive object={moteObject} />}
    </group>
  );
}
