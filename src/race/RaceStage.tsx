/**
 * RaceStage — a race's part of the scene (#671): the run clock over this player's run, what it
 * tells the friend, and the friend's boat.
 *
 * The boat is the ghosts' renderer on the poses that come in (remoteTrack.ts): no body, no wake,
 * nothing on the river that this run could touch. When the line is lost it stays as a ghost of
 * where it last was.
 */
import { useCallback, useEffect, type RefObject } from 'react';
import { useThree } from '@react-three/fiber';
import { GhostBody } from '../components/GhostBody';
import { RunClock } from '../experience/runClock/RunClock';
import type { RunClockStatus } from '../experience/runClock/runClock';
import { currentRunRecordSetup } from '../experience/runRecordFile';
import { SIM_FINGERPRINT } from '../experience/simFingerprint.generated';
import type { VehicleRigidBodyRef } from '../experience/types';
import { INPUT_FIXED_DT_MS } from '../input/InputFrame';
import { runSimCore } from '../sim/core/SimCore';
import { gameEvents } from '../systems/events/GameEvents';
import type { GhostPose } from '../systems/ghost/ghostPlayback';
import type { GhostSample } from '../systems/ghost/ghostCodec';
import { stepsToMs } from '../systems/runRecord/wsrunFile';
import { getVehicleEdge } from '../systems/vehicle/edgeChannel';
import { VEHICLES } from '../vehicles/registry';
import { race, useRace } from './pageRace';
import { runKey } from './raceContract';
import { submitRaceRun } from './raceLeague';

/** A live friend reads as someone there; a lost one as the ghosts do. */
const LIVE = { color: '#ff9ecb', emissive: '#8a2f5c', opacity: 0.6 } as const;
const LOST = { color: '#cbd5e1', emissive: '#334155', opacity: 0.32 } as const;

/** Where this run's vehicle is after the step just taken. */
function myPose(): GhostSample | null {
  const v = runSimCore().ctx.vehicle;
  if (!v.valid || !v.posOk) return null;
  return { px: v.x, py: v.y, pz: v.z, qx: v.qx, qy: v.qy, qz: v.qz, qw: v.qw, edge: getVehicleEdge() };
}

const friendPose = (_delta: number, out: GhostPose): GhostPose | null => race.track().poseAt(performance.now(), out);

/** Steps the run has taken: a split is entered during the one after. */
const taken = { steps: 0 };

function onStep(steps: number): void {
  taken.steps = steps;
  race.step(steps, stepsToMs(steps, INPUT_FIXED_DT_MS), myPose());
}

export function RaceStage({ vehicleRef }: { vehicleRef: RefObject<VehicleRigidBodyRef | null> }) {
  const { line, friendRaced } = useRace();
  const getRoot = useThree((s) => s.get);

  useEffect(() => {
    taken.steps = 0;
    return gameEvents.on('segment-enter', ({ segmentIndex }) => race.split(segmentIndex, stepsToMs(taken.steps + 1, INPUT_FIXED_DT_MS)));
  }, []);

  const report = useCallback(
    (status: RunClockStatus) => {
      switch (status.state) {
        case 'ready': {
          // The clock takes no step before the start, so nothing would draw behind the countdown.
          const { gl, scene, camera } = getRoot();
          gl.render(scene, camera);
          race.worldReady(runKey(currentRunRecordSetup(), SIM_FINGERPRINT));
          break;
        }
        case 'finished':
          race.finished(status.result.timeMs, status.result.run);
          submitRaceRun(status.result, race.getState().terms);
          break;
        case 'void':
          race.standing('void');
          break;
        case 'waiting':
        case 'racing':
        case 'none': // the room sees the player back on the menu (raceRoom.tsx)
          break;
      }
    },
    [getRoot],
  );

  return (
    <>
      <RunClock vehicleRef={vehicleRef} report={report} startAt={race.startAt} onStep={onStep} />
      <GhostBody sample={friendPose} hull={VEHICLES[friendRaced].ghostPose === 'hull'} {...(line === 'lost' ? LOST : LIVE)} />
    </>
  );
}
