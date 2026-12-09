import { useMemo } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createVegetationSurfaceMaterial, updateVegetationSurfaceMaterial } from '../../materials/foliage/createFoliageSurfaceMaterial';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import { isAutumnLike } from '../../configs/biomes';
import type { BiomeScopedDecorationProps } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { createRng } from '../../math/random';

/** This module's seeded stream (#503 A): draws are reproducible run to run. */
const random = createRng(0xe7121542);

const mergeCompatibleGeometries = (geometries: THREE.BufferGeometry[]): THREE.BufferGeometry => {
    if (!geometries.length) return new THREE.BufferGeometry();
    const normalized = geometries.map((g) => g.index ? g.toNonIndexed() : g);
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

/** The frond spread's own stream, so the pool's shape is the same whenever it is built. */
const FERN_SHAPE_SEED = 0x7e12f00d;

/** Seven tapered, bent fronds around the base; built once per pool (#595 B.1). */
function buildFernGeometry(): THREE.BufferGeometry {
    const shapeRandom = createRng(FERN_SHAPE_SEED);
    const frondCount = 7;
    const frondGeos: THREE.BufferGeometry[] = [];

    for (let i = 0; i < frondCount; i++) {
        // Frond: Plane 0.3 width, 1.2 length, 2 width segs, 5 height segs
        const geo = new THREE.PlaneGeometry(0.3, 1.2, 2, 5);

        // Initial Translation: Move base to origin (0,0,0) so rotation works
        // Plane is centered at (0,0,0), so Y goes from -0.6 to 0.6
        // We want it from 0.0 to 1.2
        geo.translate(0, 0.6, 0);

        // Manipulation to taper and bend
        const positions = geo.attributes['position'];
        const vertex = new THREE.Vector3();

        for (let k = 0; k < positions.count; k++) {
            vertex.fromBufferAttribute(positions, k);

            // Skip invalid vertices
            if (!isFinite(vertex.x) || !isFinite(vertex.y) || !isFinite(vertex.z)) {
                positions.setXYZ(k, 0, 0, 0);
                continue;
            }

            // Taper width based on height (Y)
            // Y is 0 to 1.2
            const normalizedY = Math.max(0, Math.min(1, vertex.y / 1.2));
            const widthFactor = 1.0 - Math.pow(normalizedY, 0.5); // Taper to tip
            vertex.x *= widthFactor;

            // Curve down (parabola)
            // Bend "out" (Z axis negative) as we go up
            vertex.z += -Math.pow(normalizedY * 1.5, 2.0) * 0.4;

            positions.setXYZ(k, vertex.x, vertex.y, vertex.z);
        }

        // Spread them out in a circle
        const angle = (i / frondCount) * Math.PI * 2 + (shapeRandom() * 0.5);
        geo.rotateY(angle);

        // Tilt out slightly from the base
        geo.rotateX(0.2);

        frondGeos.push(geo);
    }

    const merged = mergeCompatibleGeometries(frondGeos);

    // Validate positions before computing normals
    const pos = merged.attributes['position'];
    if (pos) {
        for (let i = 0; i < pos.count; i++) {
            if (!isFinite(pos.getX(i)) || !isFinite(pos.getY(i)) || !isFinite(pos.getZ(i))) {
                pos.setXYZ(i, 0, 0, 0);
            }
        }
    }

    merged.computeVertexNormals();
    return merged;
}

function createFernMaterial(): THREE.Material {
    const mat = new THREE.MeshStandardMaterial({
        color: '#2d5a27', // Deep forest green
        roughness: 0.90,
        metalness: 0,
        side: THREE.DoubleSide,
    });
    return createVegetationSurfaceMaterial(resolveMaterialBackend().backend, mat, { plantHeight: 1.2, windStrength: 0.05, windSpeed: 1.0 });
}

/** One fern pool across every segment (#595 B.1). */
const FERN_POOL: PoolSpec = {
    id: 'fern',
    castShadow: true,
    receiveShadow: true,
    colors: true,
    frame: (material, state) => updateVegetationSurfaceMaterial(material, state.clock.elapsedTime),
};

const FERN_GREEN = new THREE.Color('#2d5a27');
const FERN_LIGHT_GREEN = new THREE.Color('#4a7023');
const FERN_RUST = new THREE.Color('#8b4513');
const FERN_ORANGE = new THREE.Color('#d2691e');

export default function Ferns({ transforms, biome = 'canyonSummer' }: BiomeScopedDecorationProps) {
    const items = useMemo((): PooledItem[] => {
        if (!transforms) return [];
        return transforms.map((t) => {
            // Summer: green variations. Autumn: brown/orange, a few still green.
            let color: THREE.Color;
            if (isAutumnLike(biome)) {
                const isGreen = random() > 0.8;
                color = (isGreen ? FERN_GREEN : FERN_RUST).clone();
                if (!isGreen) color.lerp(FERN_ORANGE, random());
            } else {
                color = FERN_GREEN.clone().lerp(FERN_LIGHT_GREEN, random() * 0.5);
            }
            color.multiplyScalar(0.8 + random() * 0.4);

            return { position: t.position, rotation: t.rotation, scale: t.scale, color };
        });
    }, [transforms, biome]);

    if (!transforms || transforms.length === 0) return null;

    return <PooledInstances spec={FERN_POOL} geometry={buildFernGeometry} material={createFernMaterial} items={items} />;
}
