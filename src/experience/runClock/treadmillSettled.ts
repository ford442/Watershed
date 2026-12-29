/**
 * treadmillSettled.ts — is what the treadmill holds also what the world is standing on? (#660 C)
 *
 * A headless run mounts an appended segment at the end of the step that appended it: collider,
 * river bed and erosion plane, before the next step. On the page the same three are React effects
 * of the segment's component, so they land when React gets to them. A clocked run has to be the
 * run the verifier steps, so its clock takes no step while an append (or a retired segment) is
 * still on its way through React.
 */
import { publishedPlans } from '../../physics/levelWorld/levelPlans';
import { getSegmentFrames } from '../../systems/map/segmentFrames';
import { getRegisteredBathymetryCount, getRegisteredBathymetrySource } from '../../systems/water/bathymetrySampler';
import { getSegmentErosion } from '../../systems/water/erosionField';

export function isTreadmillSettled(): boolean {
  const frames = getSegmentFrames();
  if (frames.length === 0) return false;
  const plans = publishedPlans();
  if (plans.size !== frames.length || getRegisteredBathymetryCount() !== frames.length) return false;
  for (const { index } of frames) {
    if (!plans.has(index) || !getRegisteredBathymetrySource(index) || !getSegmentErosion(index)) return false;
  }
  return true;
}
