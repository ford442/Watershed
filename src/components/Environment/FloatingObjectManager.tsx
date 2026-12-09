import React, { useRef, useMemo, useEffect } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { InstancedRigidBodies, type RapierRigidBody } from '@react-three/rapier';
import {
  registerFloatingPlatform,
  unregisterFloatingPlatform,
} from '../../systems/pools/FloatingObjectRegistry';
import {
  registerFloatingWaterBody,
  unregisterFloatingWaterBody,
} from '../../systems/water/WaterForceRegistry';
import { WATER_LEVEL } from '../../constants/game';
import { FLOATING_OBJECT } from '../../constants/game';
import { NonEmptyInstancedMesh } from '../../rendering/instancing/NonEmptyInstancedMesh';
import { usePooledLayer } from '../../rendering/instancing/InstancePools';
import { type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { createRng } from '../../math/random';
import { pathLateral } from '../../utils/segmentSampler';

// =============================================================================
// TYPES
// =============================================================================
export type FloatingObjectType = 'log' | 'tire' | 'boat' | 'debris';

// =============================================================================
// GEOMETRY & MATERIAL
// =============================================================================
const geometry = new THREE.BoxGeometry(1, 1, 1);
/** Per-body centering vector, rewritten before each read (#521 F). */
const _toCenter = new THREE.Vector3();
const material = new THREE.MeshStandardMaterial({
  color: '#8B7355',
  roughness: 0.8,
  metalness: 0.1,
});
/**
 * The physics mesh's material: `InstancedRigidBodies` needs its InstancedMesh
 * (it writes each body's transform into it), but the objects draw through the
 * treadmill-wide pool below. An invisible material keeps the mesh out of every
 * pass in both renderers (colour, depth, shadow, normal); geometry, colliders,
 * raycasts and matrices are unchanged.
 */
const hiddenMaterial = new THREE.MeshBasicMaterial({ visible: false });

/**
 * Every segment's floating objects in one pool (#595 B.1), fed from the physics
 * mesh after each step. Shared geometry and material: the pool does not dispose them.
 */
const FLOATING_POOL: PoolSpec = { id: 'floating-object', castShadow: true, receiveShadow: true };
const _instanceMatrix = new THREE.Matrix4();

// =============================================================================
// FORCE CONFIG (centering only — buoyancy/drag handled by WaterForceSystem)
// =============================================================================
interface FloatingObjectManagerProps {
  /** The CatmullRomCurve3 for this segment */
  path: THREE.CatmullRomCurve3 | null;
  /** Width of the water channel */
  waterWidth?: number;
  /** Flow speed multiplier */
  flowSpeed?: number;
  /** Water level Y */
  waterLevel?: number;
  /** Max objects to spawn */
  count?: number;
  /** Segment ID for deterministic seeding */
  segmentId?: number;
}

export default function FloatingObjectManager({
  path,
  waterWidth = 12,
  waterLevel = WATER_LEVEL,
  count = 6,
  segmentId = 0,
}: FloatingObjectManagerProps) {
  const bodiesRef = useRef<RapierRigidBody[]>([]);
  const physicsMeshRef = useRef<THREE.InstancedMesh | null>(null);
  const timeRef = useRef(0);

  // Generate object instances deterministically
  const instances = useMemo(() => {
    if (!path) return [];

    const items: Array<{
      key: string;
      position: [number, number, number];
      rotation: [number, number, number];
      scale: [number, number, number];
      /**
       * What the object is. Not `type`: InstancedRigidBodies spreads each instance
       * over the RigidBody props, so a `type: 'log'` used to replace
       * `type="dynamic"` with a string Rapier does not know (it mapped to
       * undefined, i.e. body type 0 = dynamic — the same body as now).
       */
      kind: FloatingObjectType;
    }> = [];

    const rng = createRng(segmentId * 7919);

    for (let i = 0; i < count; i++) {
      const t = rng();
      const point = path.getPointAt(t);
      const tangent = path.getTangentAt(t).normalize();
      const binormal = pathLateral(tangent, new THREE.Vector3());

      // Place in water channel, not on banks
      const lateralRange = waterWidth * 0.35;
      const lateralOffset = (rng() - 0.5) * 2 * lateralRange;

      const position = point.clone().add(binormal.multiplyScalar(lateralOffset));
      position.y = waterLevel - 0.2;

      // Randomize type
      const typeRoll = rng();
      let type: FloatingObjectType;
      let scale: [number, number, number];

      if (typeRoll < 0.35) {
        type = 'log';
        scale = [0.35, 0.35, 1.8 + rng() * 0.4];
      } else if (typeRoll < 0.55) {
        type = 'tire';
        scale = [
          0.7 + rng() * 0.2,
          0.25,
          0.7 + rng() * 0.2,
        ];
      } else if (typeRoll < 0.75) {
        type = 'boat';
        scale = [
          0.9 + rng() * 0.3,
          0.35,
          1.4 + rng() * 0.4,
        ];
      } else {
        type = 'debris';
        const s = 0.25 + rng() * 0.35;
        scale = [s, s, s];
      }

      const rotation: [number, number, number] = [
        (rng() - 0.5) * 0.3,
        rng() * Math.PI * 2,
        (rng() - 0.5) * 0.3,
      ];

      items.push({
        key: `float-${segmentId}-${i}`,
        position: [position.x, position.y, position.z],
        rotation,
        scale,
        kind: type,
      });
    }

    return items;
  }, [path, waterWidth, waterLevel, count, segmentId]);

  const pooled = usePooledLayer({ spec: FLOATING_POOL, geometry, material, count: instances.length });

  // Mirror the bodies into the pool. SimCore steps Rapier at priority −90, so
  // the physics mesh already holds this frame's transforms.
  useFrame(() => {
    const mesh = physicsMeshRef.current;
    if (!mesh) return;
    for (let i = 0; i < instances.length; i += 1) {
      mesh.getMatrixAt(i, _instanceMatrix);
      pooled.setMatrixAt(i, _instanceMatrix);
    }
    pooled.commit();
  });

  // Lazy registration to avoid Rapier WASM borrow panics across segments
  const registeredHandlesRef = useRef<Set<number>>(new Set());
  const handleToApiRef = useRef<Map<number, RapierRigidBody>>(new Map());

  useEffect(() => {
    // Both refs hold the one Set / Map for the component's life.
    const registeredHandles = registeredHandlesRef.current;
    const handleToApi = handleToApiRef.current;
    return () => {
      registeredHandles.forEach((handle) => {
        unregisterFloatingPlatform(handle);
        unregisterFloatingWaterBody(handle);
      });
      registeredHandles.clear();
      handleToApi.clear();
    };
  }, [instances]);

  // Discover newly-available handles safely
  useFrame(() => {
    const arr = bodiesRef.current;
    for (let i = 0; i < instances.length; i += 1) {
      const api = arr[i];
      if (api && api.handle !== undefined && !registeredHandlesRef.current.has(api.handle)) {
        registerFloatingPlatform(api.handle);
        registerFloatingWaterBody(api.handle, {
          handle: api.handle,
          translation: () => api.translation(),
          linvel: () => api.linvel(),
          applyImpulse: (impulse, wake) => api.applyImpulse(impulse, wake),
          volume: FLOATING_OBJECT.DEBRIS_VOLUME,
          dragCoefficient: FLOATING_OBJECT.DRAG_COEFFICIENT,
          frontalArea: FLOATING_OBJECT.DRAG_AREA,
          sideArea: FLOATING_OBJECT.DRAG_AREA * 0.6,
        });
        registeredHandlesRef.current.add(api.handle);
        handleToApiRef.current.set(api.handle, api);
      }
    }
  });

  // Per-frame channel centering (independent of WASM water forces)
  useFrame((state, delta) => {
    const dt = Math.min(delta, 0.05);
    timeRef.current += dt;

    if (!path) return;

    let i = 0;
    for (const [, api] of handleToApiRef.current) {
      i += 1;

      try {
        const pos = api.translation();
        const vel = api.linvel();

        if (!pos || !vel) continue;

        // Guard against runaway / NaN state (prevents Rapier "unreachable" panic)
        if (
          !isFinite(pos.x) || !isFinite(pos.y) || !isFinite(pos.z) ||
          !isFinite(vel.x) || !isFinite(vel.y) || !isFinite(vel.z)
        ) {
          api.setTranslation({ x: 0, y: waterLevel + 2, z: 0 }, true);
          api.setLinvel({ x: 0, y: 0, z: 0 }, true);
          api.setAngvel({ x: 0, y: 0, z: 0 }, true);
          continue;
        }

        // === CENTERING FORCE (keep objects in channel) ===
        const tNearest = Math.max(0, Math.min(1, i / instances.length));
        const pathPoint = path.getPointAt(tNearest);

        const toCenter = _toCenter.set(
          pathPoint.x - pos.x,
          0,
          pathPoint.z - pos.z
        );

        const distFromCenter = Math.sqrt(
          toCenter.x * toCenter.x + toCenter.z * toCenter.z
        );

        if (distFromCenter > waterWidth * 0.4) {
          toCenter.normalize().multiplyScalar(2.0 * dt);
          api.applyImpulse({ x: toCenter.x, y: 0, z: toCenter.z }, true);
        }
      } catch {
        // skip this body this frame
      }
    }
  });

  if (!path || instances.length === 0) return null;

  return (
    <>
      <InstancedRigidBodies
        ref={bodiesRef}
        instances={instances}
        type="dynamic"
        colliders="cuboid"
        mass={FLOATING_OBJECT.DEBRIS_DENSITY * FLOATING_OBJECT.DEBRIS_VOLUME * 0.001}
        linearDamping={0.8}
        angularDamping={0.6}
        friction={0.3}
        restitution={0.2}
        canSleep={false}
      >
        <NonEmptyInstancedMesh ref={physicsMeshRef} args={[geometry, hiddenMaterial, instances.length]} />
      </InstancedRigidBodies>
      {/* Same space as the physics mesh: InstancedRigidBodies adds no transform of its own. */}
      <group ref={pooled.anchorRef} />
    </>
  );
}
