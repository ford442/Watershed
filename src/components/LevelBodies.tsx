/**
 * LevelBodies — draws one segment's physics plan (#657 C).
 *
 * Owns no bodies: `LevelPhysicsWorld` does. What cannot move (rocks, logs, slot boulders) is drawn
 * from the plan's own poses; what can (debris, trestle boards, pillars) reads its body back after
 * each step. Everything goes through the treadmill-wide instance pools. A new kind of obstacle is
 * a `plan…` function in physics/levelWorld/planBuilder.ts and one entry here.
 */
import { useMemo } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import type { LevelPhysicsWorld } from '../physics/levelWorld/LevelPhysicsWorld';
import { PILLAR_CRACK_SECONDS } from '../physics/levelWorld/pillarBreak';
import { PlanField as P, planBodiesOfKind, PlanKind, planValue, type LevelPhysicsPlan, type PlanKindId } from '../physics/levelWorld/planFormat';
import { useOptionalPhysics } from '../physics/PhysicsStage';
import { PooledInstances, usePooledLayer } from '../rendering/instancing/InstancePools';
import type { PooledItem, PoolSpec } from '../rendering/instancing/instancePoolTypes';
import { createRockSurfaceMaterial } from '../materials/foliage/createFoliageSurfaceMaterial';
import { ROCK_GEOMETRY_BUILDERS } from './Obstacles/rockGeometry';
import { createRockVariantMaterial } from './Obstacles/rockVariants';

type RockMaterial = THREE.MeshStandardMaterial | undefined;

interface Look {
  spec: PoolSpec;
  geometry: () => THREE.BufferGeometry;
  material: (rock: RockMaterial) => THREE.Material;
  /** The material is a clone of the segment's rock: one pool per rock. */
  rock?: boolean;
  /** Collider size (half-extents, or a hull's scale) → the mesh's scale. */
  scale: readonly [number, number, number];
  /** Bodies the world can move or take away. */
  moves?: boolean;
  /** Only the records of this variant. */
  variant?: number;
}

const solid = (color: string, roughness: number, metalness: number) => () =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness });
const pool = (id: string): PoolSpec => ({ id, castShadow: true, receiveShadow: true });
const unitBox = () => new THREE.BoxGeometry(1, 1, 1);

function channelRockGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.DodecahedronGeometry(1, 1);
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const vertex = new THREE.Vector3();
  const vertexNormal = new THREE.Vector3();
  for (let i = 0; i < position.count; i += 1) {
    vertex.fromBufferAttribute(position, i);
    vertexNormal.fromBufferAttribute(normal, i);
    const wave = Math.sin(vertex.x * 4.1) + Math.cos(vertex.y * 5.3) + Math.sin(vertex.z * 3.7);
    vertex.addScaledVector(vertexNormal, wave * 0.055);
    position.setXYZ(i, vertex.x, vertex.y * 0.82, vertex.z);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

function channelLogGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(0.28, 0.34, 2.9, 8);
  geometry.rotateZ(Math.PI / 2);
  geometry.computeVertexNormals();
  return geometry;
}

/** Loose, kicked-around rocks lean toward dust and fractured streaks rather than mossy growth. */
const channelRockMaterial = (rock: RockMaterial): THREE.Material =>
  createRockSurfaceMaterial(rock ? rock.clone() : new THREE.MeshStandardMaterial(), {
    mossStrength: 0.2,
    streakStrength: 0.35,
    bandStrength: 0.0,
    dustStrength: 0.35,
    rimStrength: 0.3,
    wetnessRange: 1.5,
  });

const LOOKS: ReadonlyArray<readonly [kind: PlanKindId, look: Look]> = [
  [
    PlanKind.ROCK,
    {
      spec: pool('level-rock'),
      geometry: channelRockGeometry,
      material: channelRockMaterial,
      rock: true,
      scale: [1 / 0.65, 1 / 0.45, 1 / 0.65],
    },
  ],
  [
    PlanKind.LOG,
    {
      spec: pool('level-log'),
      geometry: channelLogGeometry,
      material: solid('#7b6042', 0.92, 0),
      scale: [1 / 1.45, 1 / 0.22, 1 / 0.28],
    },
  ],
  [
    PlanKind.BOULDER,
    {
      spec: pool('level-boulder'),
      geometry: () => new THREE.DodecahedronGeometry(1, 1),
      material: solid('#5a3f30', 0.93, 0.03),
      scale: [1, 1, 1],
    },
  ],
  [
    PlanKind.PLANK,
    { spec: pool('level-plank'), geometry: unitBox, material: solid('#6b4b2a', 0.92, 0), scale: [2, 2, 2], moves: true },
  ],
  [
    PlanKind.DEBRIS,
    { spec: pool('level-debris'), geometry: unitBox, material: solid('#8B7355', 0.8, 0.1), scale: [2, 2, 2], moves: true },
  ],
  ...(['columnFractured', 'columnLayered'] as const).map(
    (column, variant) =>
      [
        PlanKind.PILLAR,
        {
          spec: pool(`level-${column}`),
          geometry: ROCK_GEOMETRY_BUILDERS[column],
          material: (rock: RockMaterial) => createRockVariantMaterial(column, rock),
          rock: true,
          scale: [1, 1, 1],
          moves: true,
          variant,
        },
      ] as const,
  ),
];

const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _matrix = new THREE.Matrix4();

function planItem(plan: LevelPhysicsPlan, i: number, look: Look): PooledItem {
  const v = (field: number) => planValue(plan, i, field);
  const [sx, sy, sz] = look.scale;
  return {
    position: new THREE.Vector3(v(P.PX), v(P.PY), v(P.PZ)),
    quaternion: new THREE.Quaternion(v(P.QX), v(P.QY), v(P.QZ), v(P.QW)),
    scale: new THREE.Vector3(v(P.SX) * sx, v(P.SY) * sy, v(P.SZ) * sz),
  };
}

/** Record `i`'s matrix as the world has it now: its body, its plan pose before it is live, nothing once it is gone. */
function writeLiveMatrix(plan: LevelPhysicsPlan, i: number, look: Look, level: LevelPhysicsWorld | null): THREE.Matrix4 {
  const v = (field: number) => planValue(plan, i, field);
  if (level?.isGone(plan, i)) return _matrix.makeScale(0, 0, 0);
  const body = level?.body(plan, i);
  if (body) {
    const at = body.translation();
    const rotation = body.rotation();
    _position.set(at.x, at.y, at.z);
    _quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
  } else {
    _position.set(v(P.PX), v(P.PY), v(P.PZ));
    _quaternion.set(v(P.QX), v(P.QY), v(P.QZ), v(P.QW));
  }
  _scale.set(v(P.SX) * look.scale[0], v(P.SY) * look.scale[1], v(P.SZ) * look.scale[2]);
  const crack = level?.crackAge(plan, i) ?? null;
  if (crack !== null) _scale.multiplyScalar(1 + Math.sin(crack * 80) * 0.015 * Math.min(1, crack / PILLAR_CRACK_SECONDS));
  return _matrix.compose(_position, _quaternion, _scale);
}

interface LayerProps {
  plan: LevelPhysicsPlan;
  records: number[];
  look: Look;
  rockMaterial: RockMaterial;
}

/** A pool drawn with the segment's rock material is one pool per material. */
const rockVariant = (look: Look, rockMaterial: RockMaterial): { variant?: string } =>
  look.rock ? { variant: rockMaterial?.uuid ?? 'default' } : {};

function StillBodies({ plan, records, look, rockMaterial }: LayerProps) {
  const items = useMemo(() => records.map((i) => planItem(plan, i, look)), [plan, records, look]);
  return (
    <PooledInstances
      spec={look.spec}
      {...rockVariant(look, rockMaterial)}
      geometry={look.geometry}
      material={() => look.material(rockMaterial)}
      items={items}
    />
  );
}

function MovingBodies({ plan, records, look, rockMaterial }: LayerProps) {
  const level = useOptionalPhysics()?.level ?? null;
  const layer = usePooledLayer({
    spec: look.spec,
    ...rockVariant(look, rockMaterial),
    geometry: look.geometry,
    material: () => look.material(rockMaterial),
    count: records.length,
  });
  // SimCore stepped the world at priority −90: the bodies hold this frame's poses.
  useFrame(() => {
    records.forEach((record, i) => layer.setMatrixAt(i, writeLiveMatrix(plan, record, look, level)));
    layer.commit();
  });
  return <group ref={layer.anchorRef} />;
}

export default function LevelBodies({ plan, rockMaterial }: { plan: LevelPhysicsPlan; rockMaterial?: RockMaterial }) {
  const layers = useMemo(
    () =>
      LOOKS.map(([kind, look]) => ({
        look,
        records: planBodiesOfKind(plan, kind).filter(
          (i) => look.variant === undefined || planValue(plan, i, P.VARIANT) === look.variant,
        ),
      })).filter((layer) => layer.records.length > 0),
    [plan],
  );
  return (
    <>
      {layers.map(({ look, records }) => {
        const Layer = look.moves ? MovingBodies : StillBodies;
        return <Layer key={look.spec.id} plan={plan} records={records} look={look} rockMaterial={rockMaterial} />;
      })}
    </>
  );
}
