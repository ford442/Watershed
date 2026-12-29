/**
 * RunClock — mounts the run clock (runClock.ts) over the run's world: one frame of it per display
 * frame, until the run is over. In the chunk of whatever started the run (the league's clock, the
 * race room); what it reports is theirs to use.
 */
import { useEffect, type RefObject } from 'react';
import { flushSync, useThree } from '@react-three/fiber';
import { wallClockEpochMs } from '../../utils/wallClock';
import type { VehicleRigidBodyRef } from '../types';
import { createRunClock, type RunClockHost } from './runClock';

/** The callbacks are the clock's for the whole run: pass stable functions. */
interface RunClockProps extends Pick<RunClockHost, 'report' | 'startAt' | 'onStep'> {
  vehicleRef: RefObject<VehicleRigidBodyRef | null>;
}

export function RunClock({ vehicleRef, report, startAt, onStep }: RunClockProps): null {
  const getRoot = useThree((s) => s.get);
  useEffect(() => {
    const clock = createRunClock({ getRoot, getBody: () => vehicleRef.current, flush: flushSync, epochMs: wallClockEpochMs, report, startAt, onStep });
    let frame = requestAnimationFrame(function tick(now) {
      if (clock.frame(now)) frame = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(frame);
      clock.dispose();
    };
  }, [getRoot, onStep, report, startAt, vehicleRef]);
  return null;
}
