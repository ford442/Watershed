import React, { useEffect, useId, useMemo } from 'react';
import * as THREE from 'three';
import { RigidBody } from '@react-three/rapier';
import type { BiomeDecorationTransform, CanyonDecorationsProps } from './Environment/types';
import { PooledInstances } from '../rendering/instancing/InstancePools';
import { pooledPackUpgrade } from '../assets/biomePacks';
import { type PooledItem, type PoolSpec } from '../rendering/instancing/instancePoolTypes';
import { createVegetationSurfaceMaterial, updateVegetationSurfaceMaterial } from '../materials/foliage/createFoliageSurfaceMaterial';
import { registerWorkerCollider, unregisterWorkerCollider } from '../physics/workerColliderRegistry';
import { hullSpecFromGeometry } from '../physics/colliderSpecsFromThree';
import { createRng } from '../math/random';
import { WATER_LEVEL } from '../constants/game';
import { pathLateral } from '../utils/segmentSampler';

type EulerTuple = [number, number, number];

interface BoulderData {
    side: number;
    lateralOffset: number;
    tangent: THREE.Vector3;
    right: THREE.Vector3;
    centerPoint: THREE.Vector3;
    alongOffset: number;
    position: THREE.Vector3;
    scale: number;
    rotation: EulerTuple;
}

interface RockPlacement {
    position: THREE.Vector3;
    scale: number;
    rotation: EulerTuple;
}

interface VegetationPlacement {
    position: THREE.Vector3;
    scale: number;
    rotation: number;
}

interface HangingGrowthPlacement {
    position: THREE.Vector3;
    scale: THREE.Vector3;
    rotation: EulerTuple;
    color: string;
}

interface DecorationData {
    largeBoulders: BoulderData[];
    smallBoulders: BoulderData[];
    wallRocks: RockPlacement[];
    vegetation: VegetationPlacement[];
    hangingGrowth: HangingGrowthPlacement[];
    rockFoam: BiomeDecorationTransform[];
}

const isFiniteVec3 = (v: THREE.Vector3 | null | undefined): v is THREE.Vector3 =>
    !!v && isFinite(v.x) && isFinite(v.y) && isFinite(v.z);

const buildRockGeometry = () => new THREE.DodecahedronGeometry(1, 1);
const buildBushGeometry = () => new THREE.SphereGeometry(1, 8, 6);
const createSmallBoulderMaterial = () =>
    new THREE.MeshStandardMaterial({ color: '#6a4b38', roughness: 0.92, metalness: 0.04 });
const createWallRockMaterial = () => new THREE.MeshStandardMaterial({ color: '#6b5a4a', roughness: 0.95 });
const createBushMaterial = () => new THREE.MeshStandardMaterial({ color: '#3a4a2a', roughness: 0.9 });

/** Length of a hanging-growth strand in its own units (before the instance's droop scale). */
const HANGING_GROWTH_LENGTH = 1.8;

/**
 * A hanging-growth strand built *upward*: attached at y = 0, tip at
 * y = HANGING_GROWTH_LENGTH, wide at the tip and narrow at the root as before.
 * Each instance turns it half a turn about z (`HANGING_FLIP`) so it hangs down
 * exactly where the old downward strand did (the strand is symmetric in x), and
 * the vegetation wind shader, which sways a vertex by its local height, moves
 * the tip and keeps the root on the wall.
 */
function buildHangingGrowthGeometry(): THREE.BufferGeometry {
    const geo = new THREE.PlaneGeometry(1, HANGING_GROWTH_LENGTH, 1, 4);
    const positions = geo.attributes['position'];
    const vertex = new THREE.Vector3();
    for (let i = 0; i < positions.count; i++) {
        vertex.fromBufferAttribute(positions, i);
        const yNorm = (vertex.y + 0.9) / 1.8;
        const taper = 1.0 - yNorm * 0.55;
        // The old strand's y was `vertex.y − 0.9` (root 0, tip −1.8): mirrored to point up.
        positions.setXYZ(i, vertex.x * taper, -(vertex.y - 0.9), vertex.z);
    }
    positions.needsUpdate = true;
    geo.computeVertexNormals();
    // The material has `vertexColors`; without a colour attribute the shader
    // reads zero. White leaves the material colour × the instance colour.
    geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(positions.count * 3).fill(1), 3));
    return geo;
}

const HANGING_FLIP = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);

/**
 * The old sway rotated the whole per-segment mesh about the segment's origin
 * (±0.045 rad about z, ±0.018 about x), which swung strands far from it by
 * metres. Now each strand sways about its root: strength ≈ 0.045 × the
 * strand's length in its own units, speed the old z sway's 0.55 rad/s.
 */
function createHangingGrowthMaterial(): THREE.Material {
    const mat = new THREE.MeshStandardMaterial({
        color: '#5a6b3d',
        roughness: 0.92,
        metalness: 0.0,
        vertexColors: true,
        side: THREE.DoubleSide,
    });
    return createVegetationSurfaceMaterial(mat, {
        plantHeight: HANGING_GROWTH_LENGTH,
        windStrength: 0.045 * HANGING_GROWTH_LENGTH,
        windSpeed: 0.55,
    });
}

/** The visual-only layers share one draw each across every segment (#595 B.1). */
const SMALL_BOULDER_POOL: PoolSpec = { id: 'canyon-deco-boulder', castShadow: true, receiveShadow: true };
const WALL_ROCK_POOL: PoolSpec = { id: 'canyon-deco-wall-rock', castShadow: true, receiveShadow: true };
/** Slot canyon only (TrackSegmentMeshes): the canyon pack's sandstone replaces the primitives (#597 D.1). */
const SMALL_BOULDER_UPGRADE = pooledPackUpgrade('canyon-deco-boulder', 'slotCanyon');
const WALL_ROCK_UPGRADE = pooledPackUpgrade('canyon-deco-wall-rock', 'slotCanyon');
const BUSH_POOL: PoolSpec = { id: 'canyon-deco-bush', castShadow: true, receiveShadow: true };
const HANGING_GROWTH_POOL: PoolSpec = {
    id: 'canyon-deco-hanging-growth',
    castShadow: true,
    receiveShadow: true,
    colors: true,
    frame: (material, state) => updateVegetationSurfaceMaterial(material, state.clock.elapsedTime),
};

interface PooledDecorationLayers {
    smallBoulders: PooledItem[];
    wallRocks: PooledItem[];
    vegetation: PooledItem[];
    hangingGrowth: PooledItem[];
}

export default function CanyonDecorations({
    riverPath,
    trackWidth = 16,
    wallHeight = 12,
    segmentSeed = 1,
    wallTightness = 0.6,
    waterLevel = WATER_LEVEL,
    rockDensityBias = 1.0,
    onRockFoamUpdate,
}: CanyonDecorationsProps) {
    // Generate deterministic decoration positions
    const decorationData = useMemo((): DecorationData => {
        if (!riverPath) {
            return { largeBoulders: [], smallBoulders: [], wallRocks: [], vegetation: [], hangingGrowth: [], rockFoam: [] };
        }

        const boulders: BoulderData[] = [];
        const wallRocks: RockPlacement[] = [];
        const vegetation: VegetationPlacement[] = [];
        const hangingGrowth: HangingGrowthPlacement[] = [];
        const sampleCount = 17;
        const rng = createRng(segmentSeed);

        const boulderChance = Math.min(0.58, Math.max(0.5, 0.45 + rockDensityBias * 0.07));

        const createBoulder = (
            side: number,
            point: THREE.Vector3,
            right: THREE.Vector3,
            tangent: THREE.Vector3,
        ): BoulderData | null => {
            if (rng() > boulderChance) return null;

            const lateralMin = trackWidth * 0.24;
            const lateralMax = trackWidth * 0.45;
            const lateralOffset = lateralMin + rng() * (lateralMax - lateralMin);
            const alongOffset = (rng() - 0.5) * 4.5;
            const position = point.clone()
                .add(right.clone().multiplyScalar(side * lateralOffset))
                .add(tangent.clone().multiplyScalar(alongOffset));
            position.y += 0.1 + rng() * 1.0;

            return {
                side,
                lateralOffset,
                tangent,
                right,
                centerPoint: point,
                alongOffset,
                position,
                scale: 1.2 + rng() * 1.8, // 1.2 - 3.0
                rotation: [
                    rng() * 0.9,
                    rng() * Math.PI * 2,
                    rng() * 0.8,
                ] as EulerTuple,
            };
        };

        const updateBoulderPosition = (boulder: BoulderData): void => {
            boulder.position = boulder.centerPoint.clone()
                .add(boulder.right.clone().multiplyScalar(boulder.side * boulder.lateralOffset))
                .add(boulder.tangent.clone().multiplyScalar(boulder.alongOffset));
            boulder.position.y += 0.15;
        };

        for (let i = 0; i < sampleCount; i++) {
            const t = (i + 0.5) / sampleCount;
            const point = riverPath.getPoint(t);
            if (!isFiniteVec3(point)) continue;

            const tangent = riverPath.getTangent(t).normalize();
            const right = pathLateral(tangent, new THREE.Vector3());
            if (!isFiniteVec3(tangent) || !isFiniteVec3(right)) continue;

            const leftBoulder = createBoulder(-1, point, right, tangent);
            const rightBoulder = createBoulder(1, point, right, tangent);

            // Create deterministic choke-points by forcing mirrored pairs with narrow safe gaps.
            if (leftBoulder && rightBoulder) {
                const innerGap = trackWidth - leftBoulder.lateralOffset - rightBoulder.lateralOffset;
                if (innerGap < 10.0 && rng() > 0.3) {
                    const leftRadius = leftBoulder.scale * 0.55;
                    const rightRadius = rightBoulder.scale * 0.55;
                    const desiredInnerGap = 6.0;
                    const centerGap = desiredInnerGap + leftRadius + rightRadius;
                    const mirroredOffset = Math.min(trackWidth * 0.42, Math.max(trackWidth * 0.2, centerGap * 0.5));

                    leftBoulder.lateralOffset = mirroredOffset;
                    rightBoulder.lateralOffset = mirroredOffset;
                    leftBoulder.alongOffset *= 0.5;
                    rightBoulder.alongOffset *= 0.5;

                    updateBoulderPosition(leftBoulder);
                    updateBoulderPosition(rightBoulder);
                }
            }

            if (leftBoulder && isFiniteVec3(leftBoulder.position)) boulders.push(leftBoulder);
            if (rightBoulder && isFiniteVec3(rightBoulder.position)) boulders.push(rightBoulder);

            for (let side = -1; side <= 1; side += 2) {
                const wallRockCount = 1 + Math.floor(rng() * 2); // 1-2
                for (let j = 0; j < wallRockCount; j++) {
                    const wallOffset = (trackWidth * 0.5) + rng() * 1.2;
                    const heightOnWall = rng() * wallHeight * 0.85;
                    const position = point.clone()
                        .add(right.clone().multiplyScalar(side * wallOffset))
                        .add(tangent.clone().multiplyScalar((rng() - 0.5) * 5.0));
                    position.y += heightOnWall;

                    if (!isFiniteVec3(position)) continue;
                    wallRocks.push({
                        position,
                        scale: 0.25 + rng() * 0.45,
                        rotation: [
                            rng() * Math.PI,
                            rng() * Math.PI * 2,
                            rng() * Math.PI,
                        ] as EulerTuple,
                    });
                }

                // Wall-clinging mid-height near-miss rocks pushed into channel by wall tightness.
                if (rng() < 0.65) {
                    const channelPush = 0.35 + wallTightness * 1.4 + rng() * 0.4;
                    const clingOffset = (trackWidth * 0.5) - channelPush;
                    const clingHeight = wallHeight * (0.3 + rng() * 0.4);
                    const clingPos = point.clone()
                        .add(right.clone().multiplyScalar(side * clingOffset))
                        .add(tangent.clone().multiplyScalar((rng() - 0.5) * 3.5));
                    clingPos.y += clingHeight;

                    if (isFiniteVec3(clingPos)) {
                        wallRocks.push({
                            position: clingPos,
                            scale: 0.45 + rng() * 0.65,
                            rotation: [
                                rng() * Math.PI * 0.6,
                                rng() * Math.PI * 2,
                                rng() * Math.PI * 0.6,
                            ] as EulerTuple,
                        });
                    }
                }

                // Sparse vegetation high on walls.
                if (rng() > 0.72) {
                    const vegOffset = (trackWidth * 0.5) + 0.8 + rng() * 1.2;
                    const position = point.clone()
                        .add(right.clone().multiplyScalar(side * vegOffset))
                        .add(tangent.clone().multiplyScalar((rng() - 0.5) * 4.0));
                    position.y += wallHeight * (0.5 + rng() * 0.35);

                    if (isFiniteVec3(position)) {
                        vegetation.push({
                            position,
                            scale: 0.35 + rng() * 0.6,
                            rotation: rng() * Math.PI * 2,
                        });
                    }
                }

                const waterlineBias = rng();
                const hangingChance = side === -1 ? 0.62 : 0.48;
                if (waterlineBias < hangingChance) {
                    const wallOffset = (trackWidth * 0.5) + 0.45 + rng() * 1.35;
                    const ledgeHeight = wallHeight * (0.18 + rng() * 0.55);
                    const droopLength = 1.2 + rng() * 2.4;
                    const position = point.clone()
                        .add(right.clone().multiplyScalar(side * wallOffset))
                        .add(tangent.clone().multiplyScalar((rng() - 0.5) * 3.5));
                    position.y += ledgeHeight;

                    if (isFiniteVec3(position)) {
                        hangingGrowth.push({
                            position,
                            scale: new THREE.Vector3(
                                0.45 + rng() * 0.35,
                                droopLength,
                                0.45 + rng() * 0.25
                            ),
                            rotation: [
                                0.05 + rng() * 0.12,
                                rng() * Math.PI * 2,
                                side * (0.12 + rng() * 0.18),
                            ] as EulerTuple,
                            color: rng() > 0.45 ? '#4b5f32' : '#6b7d46',
                        });
                    }
                }
            }
        }

        const largeBoulders = boulders.filter((b) => b.scale > 1.5);
        const smallBoulders = boulders.filter((b) => b.scale <= 1.5);

        const rockFoam = largeBoulders
            .filter((b) => b.position.y <= (waterLevel + 0.45))
            .map((b) => ({
                position: new THREE.Vector3(b.position.x, waterLevel + 0.05, b.position.z),
                rotation: new THREE.Euler(-Math.PI / 2, Math.atan2(b.tangent.x, b.tangent.z), 0),
                scale: new THREE.Vector3(b.scale * 3.0, b.scale * 3.0, 1.0),
            }));

        return { largeBoulders, smallBoulders, wallRocks, vegetation, hangingGrowth, rockFoam };
    }, [riverPath, trackWidth, wallHeight, segmentSeed, wallTightness, waterLevel, rockDensityBias]);

    useEffect(() => {
        if (onRockFoamUpdate) {
            onRockFoamUpdate(decorationData.rockFoam);
        }
    }, [decorationData.rockFoam, onRockFoamUpdate]);
    
    const pooledLayers = useMemo((): PooledDecorationLayers => ({
        smallBoulders: decorationData.smallBoulders
            .filter((boulder) => isFiniteVec3(boulder.position))
            .map((boulder) => ({
                position: boulder.position,
                rotation: new THREE.Euler(...boulder.rotation),
                scale: new THREE.Vector3(boulder.scale, boulder.scale * 0.8, boulder.scale),
            })),
        wallRocks: decorationData.wallRocks
            .filter((rock) => isFiniteVec3(rock.position))
            .map((rock) => ({
                position: rock.position,
                rotation: new THREE.Euler(...rock.rotation),
                scale: rock.scale,
            })),
        vegetation: decorationData.vegetation
            .filter((veg) => isFiniteVec3(veg.position))
            .map((veg) => ({
                position: veg.position,
                rotation: new THREE.Euler(0, veg.rotation, 0),
                scale: new THREE.Vector3(veg.scale, veg.scale * 0.6, veg.scale),
            })),
        hangingGrowth: decorationData.hangingGrowth
            .filter((growth) => isFiniteVec3(growth.position))
            .map((growth) => ({
                position: growth.position,
                // The placement's rotation, then the half turn that hangs the upward strand down.
                quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(...growth.rotation)).multiply(HANGING_FLIP),
                scale: growth.scale,
                color: new THREE.Color(growth.color),
            })),
    }), [decorationData]);
    const boulderGeometry = useMemo(() => new THREE.DodecahedronGeometry(1, 1), []);

    // Gameplay boulders, mirrored into the raft's Rapier worker (#465 C2).
    const workerKeyPrefix = `deco:${useId()}`;
    useEffect(() => {
        const keys = decorationData.largeBoulders.map((boulder, i) => {
            const key = `${workerKeyPrefix}:${i}`;
            const [rx, ry, rz] = boulder.rotation;
            registerWorkerCollider(key, () =>
                hullSpecFromGeometry(
                    boulderGeometry,
                    {
                        position: boulder.position,
                        rotation: { x: rx, y: ry, z: rz },
                        scale: { x: boulder.scale, y: boulder.scale * 0.8, z: boulder.scale },
                    },
                    { friction: 1.1, restitution: 0.05 },
                ),
            );
            return key;
        });
        return () => keys.forEach(unregisterWorkerCollider);
    }, [decorationData, boulderGeometry, workerKeyPrefix]);

    if (!riverPath) return null;
    
    return (
        <group name="canyon-decorations">
            {/* Large boulders with colliders for gameplay-critical obstacles */}
            {decorationData.largeBoulders.map((boulder, i) => (
                <RigidBody
                    key={`canyon-boulder-${segmentSeed}-${i}`}
                    type="fixed"
                    colliders="hull"
                    friction={1.1}
                    restitution={0.05}
                    position={[boulder.position.x, boulder.position.y, boulder.position.z]}
                    rotation={boulder.rotation}
                >
                    <mesh castShadow receiveShadow scale={[boulder.scale, boulder.scale * 0.8, boulder.scale]} geometry={boulderGeometry}>
                        <meshStandardMaterial color="#5a3f30" roughness={0.93} metalness={0.03} />
                    </mesh>
                </RigidBody>
            ))}

            {/* Small visual-only boulders keep density high at low physics cost */}
            {pooledLayers.smallBoulders.length > 0 && (
                <PooledInstances
                    spec={SMALL_BOULDER_POOL}
                    geometry={buildRockGeometry}
                    material={createSmallBoulderMaterial}
                    items={pooledLayers.smallBoulders}
                    upgrade={SMALL_BOULDER_UPGRADE}
                />
            )}

            {/* Wall and wall-clinging rocks */}
            {pooledLayers.wallRocks.length > 0 && (
                <PooledInstances
                    spec={WALL_ROCK_POOL}
                    geometry={buildRockGeometry}
                    material={createWallRockMaterial}
                    items={pooledLayers.wallRocks}
                    upgrade={WALL_ROCK_UPGRADE}
                />
            )}

            {/* Vegetation patches - small bushes */}
            {pooledLayers.vegetation.length > 0 && (
                <PooledInstances
                    spec={BUSH_POOL}
                    geometry={buildBushGeometry}
                    material={createBushMaterial}
                    items={pooledLayers.vegetation}
                />
            )}

            {pooledLayers.hangingGrowth.length > 0 && (
                <PooledInstances
                    spec={HANGING_GROWTH_POOL}
                    geometry={buildHangingGrowthGeometry}
                    material={createHangingGrowthMaterial}
                    items={pooledLayers.hangingGrowth}
                />
            )}
        </group>
    );
}
