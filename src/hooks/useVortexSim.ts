/**
 * useVortexSim — the page's host of SimCore's `vortex` (systems/water/vortexSimSystem.ts):
 * registers it over TrackManager's treadmill and the mounted vehicle's body, and plays the
 * roar of a whirlpool taking hold (the step calls no audio).
 */
import { useEffect, type RefObject } from 'react';
import { runSimCore } from '../sim/core/SimCore';
import { createVortexSimSystem } from '../systems/water/vortexSimSystem';
import { gameEvents } from '../systems/events/GameEvents';
import { getAudioManager } from '../systems/audio/AudioSystem';
import type { ChunkManager } from '../systems/map/ChunkManager';
import type { VehicleRigidBodyRef } from '../experience/types';
import type { RapierBody } from '../physics/rapierTypes';

export function useVortexSim(
  targetRef: RefObject<VehicleRigidBodyRef | null> | undefined,
  chunkManagerRef: RefObject<ChunkManager | null>,
): void {
  useEffect(() => {
    if (!targetRef) return undefined;
    const off = runSimCore().register(
      createVortexSimSystem({
        // The mounted vehicle is a Rapier body; the system reads parts VehicleRigidBodyRef leaves out.
        getBody: () => (targetRef.current as unknown as RapierBody | null) ?? null,
        getSegments: () => chunkManagerRef.current?.getActiveSegments() ?? [],
      }),
    );
    const offCue = gameEvents.on('vortex-enter', ({ strength }) => {
      getAudioManager()?.playSound('rapids_roar', 0.55 + strength * 0.15, 0.72);
    });
    return () => {
      offCue();
      off();
    };
  }, [chunkManagerRef, targetRef]);
}
