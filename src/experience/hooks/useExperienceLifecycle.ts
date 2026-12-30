import { useEffect, useRef, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { LIFECYCLE_FRAME_PRIORITY } from '../../constants/framePriority';
import { useSegmentAudio } from '../../hooks/useSegmentAudio';
import { useCanyonAcoustics } from '../../hooks/useCanyonAcoustics';
import { initAudio, getAudioManager } from '../../systems/audio/AudioSystem';
import { resetScoreSystemState } from '../../systems/score/ScoreSystem';
import { useGameStore } from '../../systems/GameState';
import { publishVehicleReadout } from '../vehicleReadout';
import { useStageActions, type DebugStageController } from '../../debug/debugStages';
import type { VehicleRigidBodyRef } from '../types';
import { gameEvents } from '../../systems/events/GameEvents';
import { debugTapsEnabled, setDebugTap } from '../../debug/debugTaps';

interface UseExperienceLifecycleOptions {
  debug: DebugStageController;
  vehicleRef: RefObject<VehicleRigidBodyRef | null>;
  playerVelocityRef: RefObject<number>;
}

export function useExperienceLifecycle({
  debug: controller,
  vehicleRef,
  playerVelocityRef,
}: UseExperienceLifecycleOptions) {
  const debug = useStageActions(controller);
  const { camera } = useThree();

  const currentSegmentIndex = useGameStore((s) => s.currentSegmentIndex);

  const slowFrameCount = useRef(0);
  const warnedSlowFrames = useRef(false);

  useSegmentAudio(currentSegmentIndex);

  useEffect(() => {
    resetScoreSystemState();
  }, []);

  useEffect(() => {
    void debug.runStage('audio', () => {
      initAudio(camera);
    });
  }, [camera, debug]);

  // Biome wall profile → canyon acoustics. Declared after initAudio so the
  // first pass already has a manager to talk to.
  useCanyonAcoustics();

  useFrame(() => {
    const pos = vehicleRef.current?.translation();
    if (pos && (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z))) {
      console.error('[NaNGuard] vehicle translation non-finite', pos);
    }
    const camPos = camera.position;
    const camFinite = Number.isFinite(camPos?.x) && Number.isFinite(camPos?.y) && Number.isFinite(camPos?.z);
    if (!camFinite) {
      console.error('[NaNGuard] camera position non-finite', camPos);
      return;
    }
    if (camera.matrixWorld.elements.some((v) => !Number.isFinite(v))) {
      console.error('[NaNGuard] camera matrixWorld non-finite', camera.matrixWorld.elements);
    }
    if (debugTapsEnabled()) {
      setDebugTap('cameraDiag', {
        uuid: camera.uuid,
        pos: { x: camPos.x, y: camPos.y, z: camPos.z },
        quat: {
          x: camera.quaternion.x,
          y: camera.quaternion.y,
          z: camera.quaternion.z,
          w: camera.quaternion.w,
        },
        matrixWorld: Array.from(camera.matrixWorld.elements),
      });
    }
  });

  // The stage's work is the run's own (SimCoreTick registers it); this reports it.
  useEffect(() => {
    if (!debug.isStageEnabled('stateManagement')) return;
    debug.setStageLoading('stateManagement');
    debug.setStageSuccess('stateManagement');
  }, [debug]);

  // Collision audio (#503 C): VehicleSystem.processCollision and pillar breaks
  // emitted this for months with nothing listening. One `collide_<material>`
  // per hit; processCollision already rate-limits a vehicle to one per 100 ms.
  useEffect(() => {
    return gameEvents.on('collision-sound', ({ material, force }) => {
      getAudioManager()?.playSound(`collide_${material}`, Math.min(1, force / 15));
    });
  }, []);

  useFrame((_, delta) => {
    if (!debug.isStageEnabled('stateManagement')) return;
    try {
      if (delta > 0.025) {
        slowFrameCount.current += 1;
        if (slowFrameCount.current > 60 && !warnedSlowFrames.current) {
          warnedSlowFrames.current = true;
          console.warn(
            `[Experience] Sustained slow frames detected: ${Math.round(delta * 1000)}ms ` +
              `(${Math.round(1 / delta)} FPS). Target is <17ms (60 FPS).`,
          );
        }
      } else {
        slowFrameCount.current = Math.max(0, slowFrameCount.current - 1);
      }

      const speed = vehicleRef.current && publishVehicleReadout(vehicleRef.current);
      if (speed !== null) playerVelocityRef.current = speed;
    } catch (error) {
      debug.setStageFailure('stateManagement', error);
    }
  }, LIFECYCLE_FRAME_PRIORITY);
}
