/**
 * vehicleChunks.ts — the mounts that are their own chunk, by kind. A runner-only run never mounts
 * a boat, and a map that starts on one fetches it while the menu is up; null is a vehicle that
 * ships with the scene (experience/VehicleMount.tsx).
 *
 * `prefetch` makes sure a chunk has landed before a swap, so the swap never shows an empty frame
 * (a vehicle swap mid-run, the delta hand-off). Landing it also starts the authored hull's pack
 * (#536 A.3), so the hull is there on the first frame rather than its primitive; the asset code
 * rides the chunk, the entry only carries the call.
 */
import type { ComponentType, RefObject } from 'react';
import type { VehicleRigidBodyRef } from '../experience/types';
import { lazyComponent, type LazyComponent } from '../utils/lazyComponent';
import type { VehicleKind } from './vehicleKind';

export interface VehicleMountProps {
  ref?: RefObject<VehicleRigidBodyRef | null>;
}

interface VehicleModule {
  default: ComponentType<VehicleMountProps>;
  prefetchHull(): void;
}

function vehicleChunk(importer: () => Promise<VehicleModule>): LazyComponent<VehicleMountProps> {
  return lazyComponent(async () => {
    const mod = await importer();
    mod.prefetchHull();
    return mod;
  });
}

export const VEHICLE_CHUNKS: Readonly<Record<VehicleKind, LazyComponent<VehicleMountProps> | null>> = {
  runner: null,
  raft: vehicleChunk(() => import('./RaftVehicle')),
  kayak: vehicleChunk(() => import('./KayakVehicle')),
};
