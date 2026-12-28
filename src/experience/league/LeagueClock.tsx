/**
 * LeagueClock — mounts the league clock (leagueClock.ts) over the run's world. Lazy, and only in a
 * build with a league (leagueClockChunk.ts); InnerExperience mounts it for a league run.
 */
import { useEffect, type RefObject } from 'react';
import { flushSync, useThree } from '@react-three/fiber';
import { getActiveUserRiver } from '../../systems/map/userRiverSession';
import { queueLeagueRun, type LeagueRunToSend } from '../../systems/league/submitQueue';
import { wallClockEpochMs } from '../../utils/wallClock';
import type { VehicleRigidBodyRef } from '../types';
import { createLeagueClock } from './leagueClock';

/** Into the submit queue, with the level of the player river it was on (the service has to have it to re-run it). */
function submit(run: Omit<LeagueRunToSend, 'river'>): string | null {
  const river = getActiveUserRiver();
  return queueLeagueRun({ ...run, river: river && JSON.stringify(river.level) });
}

export function LeagueClock({ vehicleRef }: { vehicleRef: RefObject<VehicleRigidBodyRef | null> }): null {
  const getRoot = useThree((s) => s.get);
  useEffect(() => {
    const clock = createLeagueClock({ getRoot, getBody: () => vehicleRef.current, flush: flushSync, epochMs: wallClockEpochMs, submit });
    let frame = requestAnimationFrame(function tick(now) {
      if (clock.frame(now)) frame = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(frame);
      clock.dispose();
    };
  }, [getRoot, vehicleRef]);
  return null;
}
