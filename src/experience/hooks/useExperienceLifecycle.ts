import { useEffect, useRef, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { LIFECYCLE_FRAME_PRIORITY } from '../../constants/framePriority';
import { useSegmentAudio } from '../../hooks/useSegmentAudio';
import { useCanyonAcoustics } from '../../hooks/useCanyonAcoustics';
import { initAudio, getAudioManager } from '../../systems/audio/AudioSystem';
import {
  awardCacheRetrievalBonus,
  applyCacheLostPenalty,
  applyPortageFailPenalty,
  resetScoreSystemState,
} from '../../systems/score/ScoreSystem';
import { useGameStore } from '../../systems/GameState';
import { publishVehicleReadout } from '../vehicleReadout';
import { getMapSurvivalMetadata } from '../../maps/survivalMetadata';
import {
  countLostCaches,
  portageRouteStatus,
  requiresPortageForSegment,
} from '../../systems/survival/portageCache';
import { dispatchPortageCacheEvent, getRunSession } from '../../systems/journey/runSession';
import { useStageActions, type DebugStageController } from '../../debug/debugStages';
import type { VehicleRigidBodyRef } from '../types';
import { gameEvents, type SegmentEnterDetail } from '../../systems/events/GameEvents';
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
  const isWipeout = useGameStore((s) => s.isWipeout);

  const slowFrameCount = useRef(0);
  const warnedSlowFrames = useRef(false);
  const previousRiskRef = useRef<{
    segmentIndex: number;
    state: string;
    requiresPortage: boolean;
  } | null>(null);

  useSegmentAudio(currentSegmentIndex);

  useEffect(() => {
    if (!isWipeout) return;
    const session = getRunSession();
    const segmentIndex = useGameStore.getState().currentSegmentIndex;
    if (session) {
      const beforeLost = countLostCaches(session.portageCache);
      const survivalMeta = getMapSurvivalMetadata(session.mapId);
      const segmentState = previousRiskRef.current?.state ?? 'Normal';
      const requiresPortage = requiresPortageForSegment(
        survivalMeta.portageRoutes ?? [],
        segmentIndex,
        segmentState,
      );
      dispatchPortageCacheEvent({ type: 'WIPEOUT', segmentIndex });
      const afterSession = getRunSession();
      const afterLost = afterSession ? countLostCaches(afterSession.portageCache) : beforeLost;
      const newlyLost = afterLost - beforeLost;
      if (newlyLost > 0) {
        applyCacheLostPenalty(newlyLost);
      }
      if (requiresPortage || previousRiskRef.current?.requiresPortage) {
        applyPortageFailPenalty();
      }
    }
    previousRiskRef.current = null;
  }, [isWipeout]);

  useEffect(() => {
    resetScoreSystemState();
    previousRiskRef.current = null;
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

  useEffect(() => {
    if (!debug.isStageEnabled('stateManagement')) return;
    try {
      debug.setStageLoading('stateManagement');

      const handleSegmentEnter = (detail: SegmentEnterDetail) => {
        const index = detail.segmentIndex;
        const segmentState = detail.segmentState;
        const session = getRunSession();
        const survivalMeta = session ? getMapSurvivalMetadata(session.mapId) : {};
        const requiresPortage = requiresPortageForSegment(
          survivalMeta.portageRoutes ?? [],
          index,
          segmentState,
        );

        const previous = previousRiskRef.current;
        if (previous && previous.segmentIndex !== index) {
          const afterExit = dispatchPortageCacheEvent({
            type: 'EXIT_SEGMENT',
            segmentIndex: previous.segmentIndex,
            survived: !useGameStore.getState().isWipeout,
          });
          // A required portage fails by being skipped, not only by wiping out —
          // running the flooded line instead of walking around it is the choice
          // the penalty is pricing.
          const routeStatus = afterExit
            ? portageRouteStatus(afterExit, previous.segmentIndex)
            : null;
          if (previous.requiresPortage && routeStatus === 'failed') {
            applyPortageFailPenalty();
          }
        }

        if (session) {
          dispatchPortageCacheEvent({
            type: 'ENTER_SEGMENT',
            segmentIndex: index,
            requiresPortage,
          });
          awardCacheRetrievalBonus(index);
        }

        previousRiskRef.current = {
          segmentIndex: index,
          state: segmentState,
          requiresPortage,
        };
      };

      const off = gameEvents.on('segment-enter', handleSegmentEnter);
      debug.setStageSuccess('stateManagement');
      return off;
    } catch (error) {
      debug.setStageFailure('stateManagement', error);
      return undefined;
    }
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
