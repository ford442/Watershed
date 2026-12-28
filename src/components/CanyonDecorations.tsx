import React, { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { BiomeDecorationTransform, CanyonDecorationsProps } from './Environment/types';
import { PooledInstances } from '../rendering/instancing/InstancePools';
import { pooledPackUpgrade } from '../assets/biomePacks';
import { type PooledItem, type PoolSpec } from '../rendering/instancing/instancePoolTypes';
import { createVegetationSurfaceMaterial, updateVegetationSurfaceMaterial } from '../materials/foliage/createFoliageSurfaceMaterial';
import { WATER_LEVEL } from '../constants/game';
import { slotDecorInputFor } from '../physics/levelWorld/planInput';
import { BOULDER_SQUASH, LARGE_BOULDER_SCALE, layoutSlotDecor } from '../terrain/slotDecor';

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

const NO_LAYERS: PooledDecorationLayers = { smallBoulders: [], wallRocks: [], vegetation: [], hangingGrowth: [] };

/**
 * A slot canyon's scenery. The boulders above LARGE_BOULDER_SCALE are solid: the physics plan
 * reads them from the same layout (terrain/slotDecor.ts) and LevelBodies draws them; here they
 * only leave foam on the water.
 */
export default function CanyonDecorations({
    riverPath,
    segmentId,
    biomeProfile,
    waterLevel = WATER_LEVEL,
    onRockFoamUpdate,
}: CanyonDecorationsProps) {
    const decor = useMemo(
        () => (riverPath ? layoutSlotDecor(riverPath, slotDecorInputFor(segmentId, biomeProfile)) : null),
        [riverPath, segmentId, biomeProfile],
    );

    const rockFoam = useMemo(
        (): BiomeDecorationTransform[] =>
            (decor?.boulders ?? [])
                .filter((b) => b.scale > LARGE_BOULDER_SCALE && b.position.y <= waterLevel + 0.45)
                .map((b) => ({
                    position: new THREE.Vector3(b.position.x, waterLevel + 0.05, b.position.z),
                    rotation: new THREE.Euler(-Math.PI / 2, Math.atan2(b.tangent.x, b.tangent.z), 0),
                    scale: new THREE.Vector3(b.scale * 3.0, b.scale * 3.0, 1.0),
                })),
        [decor, waterLevel],
    );
    useEffect(() => {
        onRockFoamUpdate?.(rockFoam);
    }, [rockFoam, onRockFoamUpdate]);

    const pooledLayers = useMemo((): PooledDecorationLayers => {
        if (!decor) return NO_LAYERS;
        const at = (p: { x: number; y: number; z: number }) => new THREE.Vector3(p.x, p.y, p.z);
        return {
            smallBoulders: decor.boulders
                .filter((boulder) => boulder.scale <= LARGE_BOULDER_SCALE)
                .map((boulder) => ({
                    position: at(boulder.position),
                    rotation: new THREE.Euler(...boulder.rotation),
                    scale: new THREE.Vector3(boulder.scale, boulder.scale * BOULDER_SQUASH, boulder.scale),
                })),
            wallRocks: decor.wallRocks.map((rock) => ({
                position: at(rock.position),
                rotation: new THREE.Euler(...rock.rotation),
                scale: rock.scale,
            })),
            vegetation: decor.vegetation.map((veg) => ({
                position: at(veg.position),
                rotation: new THREE.Euler(0, veg.rotation, 0),
                scale: new THREE.Vector3(veg.scale, veg.scale * 0.6, veg.scale),
            })),
            hangingGrowth: decor.hangingGrowth.map((growth) => ({
                position: at(growth.position),
                // The placement's rotation, then the half turn that hangs the upward strand down.
                quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(...growth.rotation)).multiply(HANGING_FLIP),
                scale: at(growth.scale),
                color: new THREE.Color(growth.color),
            })),
        };
    }, [decor]);

    if (!riverPath) return null;

    return (
        <group name="canyon-decorations">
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
