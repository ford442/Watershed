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
import { resolveMaterialBackend } from '../../../rendering/materialBackend';
import { SLOT_CANYON_STRATA } from '../utils';

type WallMaterial = THREE.Material & {
  uniforms?: Record<string, { value: unknown }>;
};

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
    // Clone material for wall to apply RiverShader effects
    const wallMaterialRef = useRef<WallMaterial | null>(null);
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

    const wallMaterial = useMemo((): WallMaterial | null => {
        if (!rockMaterial) return null;

        if (isSlotCanyon) {
            return createCanyonSurfaceMaterial(resolveMaterialBackend().backend, {
                biome: 'slotCanyon',
                wallHeight: wallHeight || 26,
                parallaxScale: 0.025,
                flowSpeed,
                mossCoverage: 1.0,
                // The memo's value: the useFrame below writes it every frame anyway, so
                // building with a second table (0.35 / 0.25) only showed for one frame.
                highWaterMark,
                highWaterIntensity,
                strata: SLOT_CANYON_STRATA,
            }) as WallMaterial;
        }

        return createRiverSurfaceMaterial(resolveMaterialBackend().backend, rockMaterial.clone(), {
            enableWetness: true,
            enableMoss: true,
            enableTriplanar: true,
            waterLevel: WALL_WATERLINE_Y,
            wetnessRange: type === 'waterfall' || type === 'splash' ? 7.5 : 4.0
        }) as WallMaterial;
    }, [wallHeight, flowSpeed, highWaterIntensity, highWaterMark, isSlotCanyon, rockMaterial, type]);

    wallMaterialRef.current = wallMaterial;

    // Update shader uniforms each frame
    useFrame((state) => {
        // No `.uniforms` test here: the TSL canyon material keeps its uniform
        // bag in userData, and the host dispatches on whichever it was handed.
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
