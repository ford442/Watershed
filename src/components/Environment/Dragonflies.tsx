import { useMemo } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BiomeDecorationProps } from './types';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import {
  createDragonflyBodyMaterial,
  createDragonflyWingMaterial,
  updateCritterMaterialTime,
} from '../../materials/critters/createCritterMaterials';
import { usePooledLayer } from '../../rendering/instancing/InstancePools';
import { type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { sinHash } from '../../math/hash';

const DUMMY_OBJ = new THREE.Object3D();
const MAX_ANIMATED = 24;
const SEED = 12.989;

const DRAGONFLY_PALETTE = ['#3a6ea5', '#5b8c3e', '#a83246', '#3aa0a0', '#8a5fb0'];

const hash = (n: number): number => sinHash(n * SEED);

// Normalize attribute sets across geometries (fills missing attrs with zeros) before merging.
const mergeCompatibleGeometries = (geometries: THREE.BufferGeometry[], useGroups = false): THREE.BufferGeometry => {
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
    return mergeGeometries(normalized, useGroups) || new THREE.BufferGeometry();
  } catch (e) {
    return new THREE.BufferGeometry();
  }
};

// Tag every vertex of a geometry with a flat "wing flap" attribute set:
// aHinge = pivot point the wing rotates around, aFlap = 0 (no flap, body/head) or +/-1 (front/back wing phase)
const paintFlap = (geo: THREE.BufferGeometry, hinge: THREE.Vector3, flap: number): THREE.BufferGeometry => {
  const positions = geo.attributes['position'];
  const hinges = new Float32Array(positions.count * 3);
  const flaps = new Float32Array(positions.count);
  for (let i = 0; i < positions.count; i++) {
    hinges[i * 3] = hinge.x;
    hinges[i * 3 + 1] = hinge.y;
    hinges[i * 3 + 2] = hinge.z;
    flaps[i] = flap;
  }
  geo.setAttribute('aHinge', new THREE.BufferAttribute(hinges, 3));
  geo.setAttribute('aFlap', new THREE.BufferAttribute(flaps, 1));
  return geo;
};

const buildWing = (
  width: number,
  height: number,
  hingeX: number,
  frontBack: number,
  mirrorZ: number,
): THREE.BufferGeometry => {
  const geo = new THREE.PlaneGeometry(width, height, 2, 1);
  geo.translate(width / 2, 0, 0); // hinge edge at local x=0
  geo.rotateX(-Math.PI / 2);
  geo.rotateY(mirrorZ < 0 ? Math.PI : 0);
  geo.translate(hingeX * (mirrorZ < 0 ? -1 : 1), 0.02, frontBack > 0 ? 0.1 : -0.05);
  paintFlap(geo, new THREE.Vector3(hingeX * (mirrorZ < 0 ? -1 : 1), 0.02, frontBack > 0 ? 0.1 : -0.05), frontBack);
  return geo;
};

const buildTrailGeometry = (): THREE.BufferGeometry => {
  const geo = new THREE.PlaneGeometry(1, 0.05);
  geo.translate(-0.5, 0, 0); // anchor at front edge so it stretches behind
  return geo;
};

// The per-segment mesh started at opacity 0 and set 0.18 on its first frame,
// before anything drew; a pool block draws nothing until its first commit.
const createTrailMaterial = (): THREE.Material =>
  new THREE.MeshBasicMaterial({
    color: '#bfe9ff',
    transparent: true,
    opacity: 0.18,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

/**
 * Motion trails: one pool for every segment (#595 B.1), rewritten each frame.
 * Additive with no depth write, drawn after the water (render order 1) so a
 * trail over the river is never covered by a water surface that sorted behind
 * it.
 */
const TRAIL_POOL: PoolSpec = { id: 'dragonfly-trail', renderOrder: 1 };

/** Body: tapered segmented cylinder + head sphere + small tail tip (no flap). */
const buildBodyGeometry = (): THREE.BufferGeometry => {
  const bodyGeo = new THREE.CylinderGeometry(0.022, 0.012, 0.5, 6);
  bodyGeo.rotateX(Math.PI / 2);
  const headGeo = new THREE.SphereGeometry(0.045, 8, 6);
  headGeo.translate(0, 0, 0.25);
  const tailGeo = new THREE.ConeGeometry(0.012, 0.08, 5);
  tailGeo.rotateX(-Math.PI / 2);
  tailGeo.translate(0, 0, -0.29);

  [bodyGeo, headGeo, tailGeo].forEach((g) => paintFlap(g, new THREE.Vector3(0, 0, 0), 0));
  const bodyMerged = mergeCompatibleGeometries([bodyGeo, headGeo, tailGeo]);
  bodyMerged.computeVertexNormals();
  return bodyMerged;
};

/** Wings: front pair (phase +1) and back pair (phase -1), hinge at body root. */
const buildWingsGeometry = (): THREE.BufferGeometry => {
  const wings = [
    buildWing(0.5, 0.13, 0.02, 1, 1),
    buildWing(0.5, 0.13, 0.02, 1, -1),
    buildWing(0.4, 0.1, 0.02, -1, 1),
    buildWing(0.4, 0.1, 0.02, -1, -1),
  ];
  const wingsMerged = mergeCompatibleGeometries(wings);
  wingsMerged.computeVertexNormals();
  return wingsMerged;
};

const createBodyMaterial = (): THREE.Material =>
  createDragonflyBodyMaterial(
    resolveMaterialBackend().backend,
    new THREE.MeshStandardMaterial({
      color: '#dddddd',
      roughness: 0.35,
      metalness: 0.45,
      vertexColors: false,
    }),
  );

const createWingMaterial = (): THREE.Material =>
  createDragonflyWingMaterial(
    resolveMaterialBackend().backend,
    new THREE.MeshPhysicalMaterial({
      color: '#cdeeff',
      transparent: true,
      opacity: 0.32,
      roughness: 0.15,
      metalness: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      iridescence: 1.0,
      iridescenceIOR: 1.3,
      iridescenceThicknessRange: [100, 420],
    }),
  );

/** The flap shader's clock, once per pool material. */
const advanceFlap = (material: THREE.Material, state: { clock: THREE.Clock }) =>
  updateCritterMaterialTime(material, state.clock.elapsedTime);

/**
 * Body and wings: one pool each for every segment (#595 B.1), rewritten each
 * frame. They were one mesh with two material groups; a pool draws one
 * material, so the parts split along those groups (same vertices, same
 * instance colour, both still cast shadows). The wing flap reads the
 * per-instance `instancePhase` the pools carry beside the colour.
 */
const BODY_POOL: PoolSpec = {
  id: 'dragonfly-body',
  castShadow: true,
  colors: true,
  attributes: { instancePhase: 1 },
  frame: advanceFlap,
};
/** Transparent with no depth write: after the water (render order 1), as the trails, since a pool sorts by the whole treadmill's bounds. */
const WING_POOL: PoolSpec = { ...BODY_POOL, id: 'dragonfly-wing', renderOrder: 1 };

export default function Dragonflies({ transforms }: BiomeDecorationProps) {
  // Per-instance state: base position, swarm spiral params, flap phase
  const swarms = useMemo(() => {
    if (!transforms) return [];
    return transforms.map((t, i) => {
      const seed = t.position.x * 0.37 + t.position.z * 0.29 + i * 1.71;
      const rotation = t.rotation || new THREE.Euler();
      const scale = t.scale ? t.scale.x : 1;
      const color = new THREE.Color(DRAGONFLY_PALETTE[Math.floor(hash(seed + 5.5) * DRAGONFLY_PALETTE.length)]);
      color.offsetHSL((hash(seed + 6.6) - 0.5) * 0.06, 0, 0);
      // Where a dragonfly past MAX_ANIMATED stays: its placement, unmoved.
      DUMMY_OBJ.position.copy(t.position);
      DUMMY_OBJ.rotation.copy(rotation);
      DUMMY_OBJ.scale.setScalar(scale);
      DUMMY_OBJ.updateMatrix();
      return {
        base: t.position.clone(),
        rest: DUMMY_OBJ.matrix.clone(),
        scale,
        color,
        phase: hash(seed),
        spiralRadius: 0.25 + hash(seed + 1.1) * 0.55,
        spiralSpeed: 0.6 + hash(seed + 2.2) * 1.1,
        spiralVertical: 0.1 + hash(seed + 3.3) * 0.25,
        angleOffset: hash(seed + 4.4) * Math.PI * 2,
      };
    });
  }, [transforms]);

  const body = usePooledLayer({
    spec: BODY_POOL,
    geometry: buildBodyGeometry,
    material: createBodyMaterial,
    count: swarms.length,
  });
  const wings = usePooledLayer({
    spec: WING_POOL,
    geometry: buildWingsGeometry,
    material: createWingMaterial,
    count: swarms.length,
  });
  const trail = usePooledLayer({
    spec: TRAIL_POOL,
    geometry: buildTrailGeometry,
    material: createTrailMaterial,
    count: Math.min(swarms.length, MAX_ANIMATED),
  });

  useFrame((state) => {
    if (!swarms.length) return;
    const t = state.clock.elapsedTime;
    const animated = Math.min(swarms.length, MAX_ANIMATED);

    for (let i = 0; i < swarms.length; i++) {
      const s = swarms[i];
      body.setColorAt(i, s.color);
      wings.setColorAt(i, s.color);
      body.setAttributeAt('instancePhase', i, s.phase);
      wings.setAttributeAt('instancePhase', i, s.phase);
      if (i >= animated) {
        body.setMatrixAt(i, s.rest);
        wings.setMatrixAt(i, s.rest);
        continue;
      }

      const angle = s.angleOffset + t * s.spiralSpeed;
      const x = s.base.x + Math.cos(angle) * s.spiralRadius;
      const z = s.base.z + Math.sin(angle) * s.spiralRadius;
      const y = s.base.y + Math.sin(t * s.spiralSpeed * 1.7 + s.angleOffset) * s.spiralVertical;

      // Velocity direction (tangent to spiral) for banking orientation + trail facing
      const vx = -Math.sin(angle) * s.spiralRadius * s.spiralSpeed;
      const vz = Math.cos(angle) * s.spiralRadius * s.spiralSpeed;
      const heading = Math.atan2(vx, vz);
      const speed = Math.hypot(vx, vz);

      DUMMY_OBJ.position.set(x, y, z);
      DUMMY_OBJ.rotation.set(0, heading, Math.sin(angle * 1.3) * 0.35); // bank into the turn
      DUMMY_OBJ.scale.setScalar(s.scale);
      DUMMY_OBJ.updateMatrix();
      body.setMatrixAt(i, DUMMY_OBJ.matrix);
      wings.setMatrixAt(i, DUMMY_OBJ.matrix);

      const trailLen = Math.min(0.6, speed * 0.5) * s.scale;
      DUMMY_OBJ.position.set(x, y, z);
      DUMMY_OBJ.rotation.set(0, heading + Math.PI, 0);
      DUMMY_OBJ.scale.set(trailLen, s.scale, 1);
      DUMMY_OBJ.updateMatrix();
      trail.setMatrixAt(i, DUMMY_OBJ.matrix);
    }

    body.commit();
    wings.commit();
    trail.commit();
  });

  if (!swarms.length) return null;

  return (
    <group>
      <group ref={body.anchorRef} />
      <group ref={wings.anchorRef} />
      <group ref={trail.anchorRef} />
    </group>
  );
}
