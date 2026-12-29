/**
 * useLessonHost — what the page does when a taught reach (systems/lessons) asks: put the player
 * back at a beat's segment, and finish the run when every beat is passed.
 */
import { useEffect, type RefObject } from 'react';
import { gameEvents } from '../../systems/events/GameEvents';
import { useGameStore } from '../../systems/GameState';
import { standAtSegmentStart } from '../../systems/map/respawnPoint';
import type { VehicleRigidBodyRef } from '../types';
import { commitTimedFinish } from '../../systems/ghost/runFinish';
import { getActiveRunKey } from '../../utils/runContext';
import type { MapRegistryId } from '../../maps/registry';

export function useLessonHost(vehicleRef: RefObject<VehicleRigidBodyRef | null>, mapId: MapRegistryId): void {
  useEffect(() => {
    const offRewind = gameEvents.on('lesson-rewind', ({ segmentIndex }) => {
      const body = vehicleRef.current;
      if (body) standAtSegmentStart(body, useGameStore.getState().spawnPoints, segmentIndex);
    });
    const offFinished = gameEvents.on('lessons-finished', () => {
      const state = useGameStore.getState();
      if (state.isJourneyComplete) return;
      // The timed best is committed before the flip (see TrackManager's finish).
      commitTimedFinish(getActiveRunKey(mapId), mapId);
      state.setJourneyComplete();
    });
    return () => {
      offRewind();
      offFinished();
    };
  }, [vehicleRef, mapId]);
}
