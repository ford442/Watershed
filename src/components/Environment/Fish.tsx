import { useMemo } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { WATER_LEVEL } from '../../constants/game';
import type { BiomeDecorationProps } from './types';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import { createFishBodyMaterial, createFishRingMaterial, updateCritterMaterialTime } from '../../materials/critters/createCritterMaterials';
import { usePooledLayer } from '../../rendering/instancing/InstancePools';
import { type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { sinHash } from '../../math/hash';

const DUMMY_OBJ = new THREE.Object3D();
const LOCAL_FORWARD = new THREE.Vector3(0, 0, 1);
const TEMP_VEL = new THREE.Vector3();
const TEMP_QUAT = new THREE.Quaternion();
const TILT_QUAT = new THREE.Quaternion();
const TILT_AXIS = new THREE.Vector3(1, 0, 0);

const MAX_ANIMATED = 36;
const SEED = 6.911;

const SILVER_PALETTE = ['#c9d8e0', '#aebfca', '#b8ccd6', '#d4e2e8'];
const DARK_PALETTE = ['#3a3324', '#46402c', '#33422f', '#3e3b2a'];
const RING_DUMMY = new THREE.Object3D();
const RING_LIFETIME = 1.0;

const hash = (n: number): number => sinHash(n * SEED);

// Normalize attribute sets across geometries (fills missing attrs with zeros) before merging.
const mergeCompatibleGeometries = (geometries: THREE.BufferGeometry[]): THREE.BufferGeometry => {
  if (!geometries.length) return new THREE.BufferGeometry();
  const normalized = geometries.map((g) => (g.index ? g.toNonIndexed() : g));
  const attrNames = new Set<string>();
  normalized.forEach((g) => Object.keys(g.attributes).forEach((n) => attrNames.add(n)));
  normalized.forEach((g) => {
    attrNames.forEach((name) => {
      if (!g.getAttribute(name)) {
        const refGeo = normalized.find((h) => h.getAttribute(name));
        const positionAttr = g.getAttribute('position');
        if (!refGeo || !positionAttr) return;
        const ref = refGeo.getAttribute(name);
        g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(positionAttr.count * ref.itemSize), ref.itemSize));
      }
    });
  });
  try {
    return mergeGeometries(normalized) || new THREE.BufferGeometry();
  } catch (e) {
    return new THREE.BufferGeometry();
  }
};

// Tag each vertex with how strongly the swim-wiggle wave should affect it,
// based on how far back (toward -Z, the tail) the vertex sits.
const paintTailWeight = (geo: THREE.BufferGeometry): THREE.BufferGeometry => {
  const positions = geo.attributes['position'];
  const weights = new Float32Array(positions.count);
  for (let i = 0; i < positions.count; i++) {
    const z = positions.getZ(i);
    weights[i] = THREE.MathUtils.smoothstep(-z, -0.05, 0.95);
  }
  geo.setAttribute('aTailWeight', new THREE.BufferAttribute(weights, 1));
  return geo;
};

/** Body: nose-to-mid frustum + mid-to-tail frustum + flattened tail fin + dorsal fin. */
const buildBodyGeometry = (): THREE.BufferGeometry => {
  const front = new THREE.CylinderGeometry(0.04, 0.2, 0.5, 8);
  front.rotateX(Math.PI / 2);
  front.translate(0, 0, 0.25);

  const back = new THREE.CylinderGeometry(0.2, 0.05, 0.6, 8);
  back.rotateX(Math.PI / 2);
  back.translate(0, 0, -0.3);

  const tailFin = new THREE.ConeGeometry(0.26, 0.4, 4);
  tailFin.rotateX(Math.PI / 2);
  tailFin.rotateY(Math.PI / 4);
  tailFin.scale(1, 0.18, 1);
  tailFin.translate(0, 0, -0.78);

  const dorsalFin = new THREE.PlaneGeometry(0.32, 0.18);
  dorsalFin.rotateY(Math.PI / 2);
  dorsalFin.translate(0, 0.18, -0.05);

  [front, back, tailFin, dorsalFin].forEach((g) => g.computeVertexNormals());

  const merged = mergeCompatibleGeometries([front, back, tailFin, dorsalFin]);
  merged.computeVertexNormals();
  paintTailWeight(merged);
  // The material has vertexColors on and the shape has no colour of its own:
  // white, so the instance colour alone tints it. Without the attribute the
  // GLSL program read whatever generic value the GL context last held there
  // (the node material skips vertex colour on a geometry without one).
  const white = new Float32Array(merged.getAttribute('position').count * 3).fill(1);
  merged.setAttribute('color', new THREE.BufferAttribute(white, 3));
  return merged;
};

const buildRingGeometry = (): THREE.BufferGeometry => {
  const geo = new THREE.RingGeometry(0.3, 0.5, 20);
  geo.rotateX(-Math.PI / 2);
  return geo;
};

const createBodyMaterial = (): THREE.Material =>
  createFishBodyMaterial(
    resolveMaterialBackend().backend,
    new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.35,
      metalness: 0.25,
      vertexColors: true,
      side: THREE.DoubleSide,
    }),
  );

const createRingMaterial = (): THREE.Material =>
  createFishRingMaterial(
    resolveMaterialBackend().backend,
    new THREE.MeshBasicMaterial({
      color: '#dff6ff',
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );

/**
 * Bodies: one pool for every segment (#595 B.1), rewritten each frame. The
 * swim wave reads the per-instance `instancePhase` / `instanceFreq` the pool
 * carries beside the colour.
 */
const BODY_POOL: PoolSpec = {
  id: 'fish-body',
  castShadow: true,
  colors: true,
  attributes: { instancePhase: 1, instanceFreq: 1 },
  frame: (material, state) => updateCritterMaterialTime(material, state.clock.elapsedTime),
};

/**
 * Landing rings: one pool, opacity per instance (`ringAlpha`). Render order
 * 0.5 like the rock foam: a pooled mesh sorts by the whole treadmill's bounds,
 * and a ring on the surface must still draw after the water (0).
 */
const RING_POOL: PoolSpec = { id: 'fish-ring', renderOrder: 0.5, attributes: { ringAlpha: 1 } };

/** A ring slot with nothing to show: no area, at its fish (keeps the block's bounds tight). */
const hideRing = (target: THREE.Matrix4, at: THREE.Vector3): THREE.Matrix4 =>
  target.makeScale(0, 0, 0).setPosition(at);
const HIDDEN_RING = new THREE.Matrix4();

export default function Fish({ transforms }: BiomeDecorationProps) {
  // Per-fish behaviour state: base transform, schooling wander params, jump timing
  const fish = useMemo(() => {
    if (!transforms) return [];
    return transforms.map((t, i) => {
      const seed = t.position.x * 0.43 + t.position.z * 0.31 + i * 1.61;
      const isSilver = hash(seed) > 0.45;
      const palette = isSilver ? SILVER_PALETTE : DARK_PALETTE;
      const color = new THREE.Color(palette[Math.floor(hash(seed + 1.3) * palette.length)]);
      color.multiplyScalar(0.85 + hash(seed + 2.6) * 0.3);
      const scale = t.scale ? t.scale.x : 1;
      // Where a fish past MAX_ANIMATED stays: its placement, unmoved.
      DUMMY_OBJ.position.copy(t.position);
      DUMMY_OBJ.rotation.copy(t.rotation || new THREE.Euler());
      DUMMY_OBJ.scale.setScalar(scale);
      DUMMY_OBJ.updateMatrix();

      return {
        base: t.position.clone(),
        rest: DUMMY_OBJ.matrix.clone(),
        scale,
        color,
        phase: hash(seed + 3.9),
        freq: 4.0 + hash(seed + 5.2) * 3.0,
        wanderRadius: 0.3 + hash(seed + 6.5) * 0.7,
        wanderSpeed: 0.25 + hash(seed + 7.8) * 0.5,
        angleOffset: hash(seed + 9.1) * Math.PI * 2,
        jumpPeriod: 20 + hash(seed + 10.4) * 20,
        jumpStart: hash(seed + 11.7) * 40,
        nearSurface: t.position.y > WATER_LEVEL - 1.0,
        wasJumping: false,
        ringLife: 0,
        ringX: 0,
        ringZ: 0,
      };
    });
  }, [transforms]);

  const animatedCount = Math.min(fish.length, MAX_ANIMATED);
  const body = usePooledLayer({
    spec: BODY_POOL,
    geometry: buildBodyGeometry,
    material: createBodyMaterial,
    count: fish.length,
  });
  const ring = usePooledLayer({
    spec: RING_POOL,
    geometry: buildRingGeometry,
    material: createRingMaterial,
    count: animatedCount,
  });

  useFrame((state, delta) => {
    if (!fish.length) return;
    const t = state.clock.elapsedTime;

    for (let i = 0; i < fish.length; i++) {
      const f = fish[i];
      body.setColorAt(i, f.color);
      body.setAttributeAt('instancePhase', i, f.phase);
      body.setAttributeAt('instanceFreq', i, f.freq);
      if (i >= animatedCount) {
        body.setMatrixAt(i, f.rest);
        continue;
      }

      const angle = f.angleOffset + t * f.wanderSpeed;
      const x = f.base.x + Math.cos(angle) * f.wanderRadius;
      let y = f.base.y;
      const z = f.base.z + Math.sin(angle * 0.9) * f.wanderRadius;

      const vx = -Math.sin(angle) * f.wanderRadius * f.wanderSpeed;
      const vz = Math.cos(angle * 0.9) * f.wanderRadius * f.wanderSpeed * 0.9;

      let pitch = 0;
      let isJumping = false;
      if (f.nearSurface) {
        const cycleTime = ((t + f.jumpStart) % f.jumpPeriod);
        const jumpDuration = 0.9;
        if (cycleTime < jumpDuration) {
          isJumping = true;
          const arc = Math.sin((cycleTime / jumpDuration) * Math.PI);
          y += arc * 1.1;
          pitch = arc * 0.6 * (cycleTime < jumpDuration / 2 ? 1 : -1);
        }
      }

      // Landing: spawn a ripple ring on the water surface where the fish re-enters
      if (f.wasJumping && !isJumping) {
        f.ringLife = RING_LIFETIME;
        f.ringX = x;
        f.ringZ = z;
      }
      f.wasJumping = isJumping;

      TEMP_VEL.set(vx, 0, vz);
      if (TEMP_VEL.lengthSq() < 1e-5) TEMP_VEL.set(0, 0, 1);
      TEMP_VEL.normalize();
      TEMP_QUAT.setFromUnitVectors(LOCAL_FORWARD, TEMP_VEL);

      if (pitch !== 0) {
        TILT_QUAT.setFromAxisAngle(TILT_AXIS, pitch);
        TEMP_QUAT.multiply(TILT_QUAT);
      }

      DUMMY_OBJ.position.set(x, y, z);
      DUMMY_OBJ.quaternion.copy(TEMP_QUAT);
      DUMMY_OBJ.scale.setScalar(f.scale);
      DUMMY_OBJ.updateMatrix();
      body.setMatrixAt(i, DUMMY_OBJ.matrix);

      // The splash ring for this fish slot, if active
      if (f.ringLife > 0) {
        f.ringLife = Math.max(0, f.ringLife - delta);
        const age = 1 - f.ringLife / RING_LIFETIME;
        const ringScale = 0.2 + age * 1.6;
        RING_DUMMY.position.set(f.ringX, WATER_LEVEL + 0.01, f.ringZ);
        RING_DUMMY.scale.setScalar(ringScale);
        RING_DUMMY.updateMatrix();
        ring.setMatrixAt(i, RING_DUMMY.matrix);
        ring.setAttributeAt('ringAlpha', i, (1 - age) * 0.6);
      } else {
        ring.setMatrixAt(i, hideRing(HIDDEN_RING, f.base));
        ring.setAttributeAt('ringAlpha', i, 0);
      }
    }

    body.commit();
    ring.commit();
  });

  if (!fish.length) return null;

  return (
    <group>
      <group ref={body.anchorRef} />
      <group ref={ring.anchorRef} />
    </group>
  );
}
