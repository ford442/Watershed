import { useMemo, useRef } from 'react';
import type * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { WALL_WATERLINE_Y } from '../../../constants/game';
import {
    createRiverSurfaceMaterial,
    updateRiverSurfaceMaterial,
} from '../../../materials/river/createRiverSurfaceMaterial';
import {
    createCanyonSurfaceMaterial,
    updateCanyonSurfaceMaterial,
} from '../../../materials/canyon/createCanyonSurfaceMaterial';

interface WallMaterialInput {
    segmentState: string;
    rockMaterial: THREE.Material | null | undefined;
    isSlotCanyon: boolean;
    wallHeight: number | undefined;
    flowSpeed: number;
    type: string;
    weatherWetnessRef: { current: number } | null | undefined;
}

/** The segment's wall-shell material (river or slot-canyon surface) and its per-frame uniform updates. Split from TrackSegmentMeshes. */
export function useWallMaterial({
    segmentState,
    rockMaterial,
    isSlotCanyon,
    wallHeight,
    flowSpeed,
    type,
    weatherWetnessRef,
}: WallMaterialInput) {
    // Clone material for wall to apply the river surface effects
    const wallMaterialRef = useRef<THREE.Material | null>(null);
    const highWaterMark = useMemo(() => {
        if (segmentState === 'WashedOut') return 0.42;
        if (segmentState === 'Flooded') return 0.32;
        if (segmentState === 'HighFlow') return 0.24;
        return 0.15;
    }, [segmentState]);

    const highWaterIntensity = useMemo(() => {
        if (segmentState === 'WashedOut') return 1.0;
        if (segmentState === 'Flooded') return 1.0;
        if (segmentState === 'HighFlow') return 0.7;
        return 0.35;
    }, [segmentState]);

    const wallMaterial = useMemo((): THREE.Material | null => {
        if (!rockMaterial) return null;

        if (isSlotCanyon) {
            return createCanyonSurfaceMaterial({
                biome: 'slotCanyon',
                wallHeight: wallHeight || 26,
                parallaxScale: 0.025,
                flowSpeed,
                mossCoverage: 1.0,
                // The memo's value: the useFrame below writes it every frame anyway, so
                // building with a second table (0.35 / 0.25) only showed for one frame.
                highWaterMark,
                highWaterIntensity,
            });
        }

        return createRiverSurfaceMaterial(rockMaterial.clone(), {
            enableWetness: true,
            enableMoss: true,
            enableTriplanar: true,
            waterLevel: WALL_WATERLINE_Y,
            wetnessRange: type === 'waterfall' || type === 'splash' ? 7.5 : 4.0
        });
    }, [wallHeight, flowSpeed, highWaterIntensity, highWaterMark, isSlotCanyon, rockMaterial, type]);

    wallMaterialRef.current = wallMaterial;

    // Update surface uniforms each frame
    useFrame((state) => {
        // No `.uniforms` test here: the canyon material keeps its uniform bag
        // in userData, and the host reads it from there.
        if (isSlotCanyon && wallMaterialRef.current) {
            updateCanyonSurfaceMaterial(wallMaterialRef.current, {
                flowSpeed,
                mossCoverage: 1.0,
                highWaterMark,
                highWaterIntensity,
            }, state.clock.elapsedTime);
        } else if (wallMaterialRef.current) {
            updateRiverSurfaceMaterial(wallMaterialRef.current, state.clock.elapsedTime, {
                waterLevel: WALL_WATERLINE_Y,
                weatherWetness: weatherWetnessRef?.current || 0,
            });
        }
    });

    // Cleanup cloned material on unmount
    useMemo(() => {
        return () => {
            if (wallMaterialRef.current) {
                wallMaterialRef.current.dispose();
            }
        };
    }, []);

    return { wallMaterial };
}
