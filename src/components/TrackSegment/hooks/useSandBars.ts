import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { isSummerLike } from '../../../configs/biomes';
import type { TrackSegmentMeshesProps } from '../types';

/** Summer-biome sand bar mesh + material, disposed on change/unmount. Split from TrackSegmentMeshes. */
export function useSandBars(
    biome: TrackSegmentMeshesProps['biome'],
    sandBars: TrackSegmentMeshesProps['placementData']['sandBars'],
) {
    const sandBarGeometry = useMemo(() => {
        if (!isSummerLike(biome) || !Array.isArray(sandBars) || sandBars.length === 0) {
            return null;
        }

        const positions: number[] = [];
        const uvs: number[] = [];
        const indices: number[] = [];
        let baseIndex = 0;

        for (let i = 0; i < sandBars.length; i++) {
            const bar = sandBars[i];
            if (!bar?.center || !bar?.tangent || !bar?.binormal || !isFinite(bar.width) || !isFinite(bar.length)) continue;

            const center = bar.center;
            const tangent = bar.tangent;
            const binormal = bar.binormal;
            const halfW = bar.width * 0.5;
            const halfL = bar.length;

            const corners = [
                center.clone().addScaledVector(binormal, -halfW).addScaledVector(tangent, -halfL),
                center.clone().addScaledVector(binormal, halfW).addScaledVector(tangent, -halfL),
                center.clone().addScaledVector(binormal, halfW).addScaledVector(tangent, halfL),
                center.clone().addScaledVector(binormal, -halfW).addScaledVector(tangent, halfL),
            ];

            for (let c = 0; c < corners.length; c++) {
                const vertex = corners[c];
                positions.push(vertex.x, vertex.y, vertex.z);
            }

            uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
            indices.push(baseIndex, baseIndex + 1, baseIndex + 2, baseIndex, baseIndex + 2, baseIndex + 3);
            baseIndex += 4;
        }

        if (positions.length === 0) return null;

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
        geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
        geometry.setIndex(indices);
        geometry.computeVertexNormals();
        return geometry;
    }, [biome, sandBars]);

    useEffect(() => {
        return () => {
            sandBarGeometry?.dispose();
        };
    }, [sandBarGeometry]);

    const sandBarMaterial = useMemo(() => new THREE.MeshStandardMaterial({
        color: '#d4b483',
        roughness: 1.0,
        metalness: 0.0,
    }), []);

    useEffect(() => {
        return () => {
            sandBarMaterial.dispose();
        };
    }, [sandBarMaterial]);

    return { sandBarGeometry, sandBarMaterial };
}
