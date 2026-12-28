import { Suspense, type RefObject } from 'react';
import { WATER_LEVEL } from '../constants/game';
import { lazyComponent } from '../utils/lazyComponent';
import { SplashSystem } from '../systems/water/SplashSystem';
import WaterForceSystem from '../systems/water/WaterForceSystem';
import { useLOD } from '../systems/lod/LODManager';
import type { VehicleRigidBodyRef } from './types';
import type { VehicleKind } from '../vehicles/vehicleKind';
import { VEHICLES } from '../vehicles/registry';

interface WaterReflectionLayerProps {
  enabled: boolean;
  enableReflections: boolean;
}

// High / Ultra only, so its code (and the mirror math) stays out of the entry
// chunk; fetched on the first mount under a preset that reflects.
const WaterReflectionChunk = lazyComponent(() => import('../components/WaterReflection'));

/** Planar water reflection pass — mounted outside the Rapier physics world. */
export function WaterReflectionLayer({ enabled, enableReflections }: WaterReflectionLayerProps) {
  const { config } = useLOD();
  if (!enabled || !enableReflections || !config.enableReflections) return null;

  return (
    <Suspense fallback={null}>
      <WaterReflectionChunk.Component
        waterLevel={WATER_LEVEL}
        resolution={config.reflectionResolution}
        updateInterval={config.reflectionUpdateInterval}
        reflectionStrength={config.reflectionStrength}
      />
    </Suspense>
  );
}

// The field's host needs the node-material chunk (its kernel lives there), so
// its own code stays out of the entry chunk too; it fetches on first mount.
const VisualWaterFieldChunk = lazyComponent(() => import('../components/VisualWaterField'));

/**
 * The visual water field (#595 C): a fine GPU height / foam window the water
 * material samples, forced by the SWE frames, and the wall spray gated on it.
 * Off on Low (the host resolves the budget); render-only.
 */
export function VisualWaterFieldLayer({ enabled }: { enabled: boolean }) {
  if (!enabled) return null;
  return (
    <Suspense fallback={null}>
      <VisualWaterFieldChunk.Component />
    </Suspense>
  );
}

interface WaterPhysicsEffectsProps {
  vehicleRef: RefObject<VehicleRigidBodyRef | null>;
  vehicleType: VehicleKind;
  enabled: boolean;
  wasmWaterTest?: boolean;
}

/** Splash / mist / bow-wave water-contact VFX — mounted inside Physics. */
export function WaterPhysicsEffects({
  vehicleRef,
  vehicleType,
  enabled,
  wasmWaterTest = false,
}: WaterPhysicsEffectsProps) {
  if (!enabled) return null;

  return (
    <>
      {!wasmWaterTest && (
        <WaterForceSystem
          vehicleRef={vehicleRef}
          vehicleType={vehicleType}
          waterLevel={WATER_LEVEL}
        />
      )}
      <SplashSystem
        playerRef={vehicleRef}
        waterLevel={WATER_LEVEL}
        waterWidth={12}
        isRaft={VEHICLES[vehicleType].floats}
        maxVelocity={15}
      />
    </>
  );
}

/**
 * Water surface adjuncts wired at scene root.
 * FlowingWater mesh lives on TrackSegment; use the named exports for correct Physics nesting.
 */
export default function WaterStack(props: WaterReflectionLayerProps & WaterPhysicsEffectsProps) {
  return (
    <>
      <WaterReflectionLayer enabled={props.enabled} enableReflections={props.enableReflections} />
      <VisualWaterFieldLayer enabled={props.enabled} />
      <WaterPhysicsEffects
        vehicleRef={props.vehicleRef}
        vehicleType={props.vehicleType}
        enabled={props.enabled}
      />
    </>
  );
}
