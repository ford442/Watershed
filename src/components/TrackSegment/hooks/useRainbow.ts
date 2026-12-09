import { useMemo } from 'react';
import * as THREE from 'three';
import { hasFiniteCoordinates } from '../utils';
import { pathLateral } from '../../../utils/segmentSampler';

interface RainbowInput {
    segmentId: number;
    segmentPath: THREE.Curve<THREE.Vector3> | null | undefined;
    type: string;
    isNight: boolean;
    particleDensity: number;
    timeOfDay: number;
    sunDirection: THREE.Vector3;
}

/** The splash segment's rainbow: daylight/mist opacity and the bow's placement. Split from TrackSegmentMeshes. */
export function useRainbow({
    segmentId,
    segmentPath,
    type,
    isNight,
    particleDensity,
    timeOfDay,
    sunDirection,
}: RainbowInput) {
    const rainbowOpacity = useMemo(() => {
        if (type !== 'splash' || isNight) return 0;
        const dayIn = THREE.MathUtils.smoothstep(timeOfDay, 0.15, 0.22);
        const dayOut = 1 - THREE.MathUtils.smoothstep(timeOfDay, 0.72, 0.8);
        const daytimeFactor = THREE.MathUtils.clamp(dayIn * dayOut, 0, 1);
        const mistFactor = THREE.MathUtils.smoothstep(particleDensity, 0.3, 0.6);
        return THREE.MathUtils.clamp(0.45 * daytimeFactor * mistFactor, 0, 0.45);
    }, [isNight, particleDensity, timeOfDay, type]);

    // The sun vector is one shared, mutated object: read the horizontal parts as
    // values so the placement re-runs when the sun moves (its height is unused).
    const sunX = sunDirection.x;
    const sunZ = sunDirection.z;
    const rainbowPlacement = useMemo(() => {
        if (type !== 'splash' || !segmentPath) return null;
        try {
            const t = 0.25;
            const point = segmentPath.getPoint(t);
            const tangent = segmentPath.getTangent(t).normalize();
            if (!hasFiniteCoordinates(point)) return null;

            // The bow faces the sunward side of the path lateral (the one sign, #535 B).
            const lateral = pathLateral(tangent, new THREE.Vector3());
            const toSun = new THREE.Vector3(sunX, 0, sunZ);
            if (toSun.lengthSq() > 0.0001) {
                toSun.normalize();
                if (lateral.dot(toSun) < 0) lateral.multiplyScalar(-1);
            }

            const yaw = Math.atan2(lateral.x, lateral.z);
            return {
                position: point.clone().add(new THREE.Vector3(0, 4.2, 0)),
                rotation: new THREE.Euler(Math.PI / 2, yaw, 0),
            };
        } catch (error) {
            console.warn(`[TrackSegment ${segmentId}] Failed to compute rainbow placement`, error);
            return null;
        }
    }, [segmentId, segmentPath, sunX, sunZ, type]);

    return { rainbowOpacity, rainbowPlacement };
}
