/**
 * ExpeditionStage.tsx — an expedition's part of the scene (#684 B), lazy and only for that mode: the
 * gates of the fork ahead, and the page's own jobs around it. The rules are the sim's
 * (`systems/expedition/expeditionSimSystem.ts`); nothing here can change a run.
 *
 *  - The next fork's channels are drawn in idle time, as soon as a reach is entered: minutes before
 *    the vehicle is there, and never in a step or a segment mount.
 *  - Where the vehicle is against that fork goes to the HUD's cards (`forkReadout.ts`).
 *  - The depth is written down as it is reached, so a run left early counts.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import { ForkGates } from '../../components/Expedition/ForkGates';
import { getExpeditionView } from '../../systems/expedition/expeditionRun';
import { getBestDepth, recordDepth } from '../../systems/expedition/expeditionLedger';
import { expeditionRuntime } from '../../systems/expedition/expeditionSimSystem';
import { findSegmentFrameAt, getSegmentFrame, getSegmentFrames, resolveSegmentAnchor } from '../../systems/map/segmentFrames';
import { setForkReadout } from '../../ui/expedition/forkReadout';
import { useExpeditionView } from '../../ui/expedition/useExpeditionView';
import { getActiveRunKey } from '../../utils/runContext';
import { whenIdle } from '../../utils/whenIdle';
import type { VehicleRigidBodyRef } from '../types';

/** Seconds between two readings for the HUD. */
const READ_EVERY = 0.2;

export default function ExpeditionStage({ vehicleRef }: { vehicleRef: RefObject<VehicleRigidBodyRef | null> }) {
  const { depth, fork } = useExpeditionView();
  const wait = useRef(0);

  useEffect(() => {
    setForkReadout({ best: getBestDepth(getActiveRunKey()) });
    return () => setForkReadout(null);
  }, []);
  useEffect(() => recordDepth(getActiveRunKey(), depth), [depth]);
  useEffect(() => whenIdle(() => expeditionRuntime.get()?.prepareExpeditionFork()), [depth]);

  useFrame((_, dt) => {
    wait.current -= dt;
    if (wait.current > 0) return;
    wait.current = READ_EVERY;
    const at = vehicleRef.current?.translation();
    const { reaches, fork: ahead, over } = getExpeditionView();
    const reach = reaches[reaches.length - 1];
    const here = at && findSegmentFrameAt(getSegmentFrames(), at);
    // The results read where the run ended.
    if (!at || !here || !reach || !ahead || over) return;
    const along = (at.z - here.zStart) / (here.zEnd - here.zStart);
    const left = ahead.segment + ahead.t - (here.index + Math.min(1, Math.max(0, along)));
    const metres = Math.max(0, (left * reach.length) / reach.segments);
    const pool = getSegmentFrame(ahead.segment);
    const middle = pool && resolveSegmentAnchor(pool, { t: ahead.t, lateral: 0 });
    setForkReadout({ metres: Math.round(metres / 10) * 10, side: middle && at.x >= middle[0] ? 1 : 0 });
  });

  return fork ? <ForkGates fork={fork} /> : null;
}
