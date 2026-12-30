/**
 * SimThreadRunner — the runner drawn from a run on the sim worker (`?simThread=1`, #661 A).
 *
 * A spike behind a flag: docs/reference/ADR_SIM_THREAD.md says what it measured and what it
 * leaves out. It takes RunnerVehicle's place in VehicleMount. The run's authority is
 * `createHeadlessRun` in the sim worker (sim/thread/simThreadHost.ts); here a mirror of its
 * body stands behind `vehicleRef`, so the camera follow, the treadmill, the water window and
 * the HUD read it as they read the Rapier body.
 *
 * Per frame, at −95 (after the input hub, before SimCoreTick): send this frame's input and
 * camera, then place the mirror from the newest answer. The page's SimCore keeps its weather,
 * sky, biome, survival, hazard and score systems, fed by the mirror, for the HUD and the
 * ghost; the systems that own the Rapier world leave it (`LEFT_TO_THE_SIM`).
 *
 * If the worker or the run cannot start, the plain RunnerVehicle mounts instead.
 */
import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import RunnerVehicle from '../vehicles/RunnerVehicle';
import { createRunnerPhysicsState } from '../vehicles/RunnerVehicle/hooks/runnerPhysicsState';
import { syncRunnerCamera } from '../vehicles/RunnerVehicle/runnerCameraSync';
import { updateRunnerFovKick } from '../vehicles/RunnerVehicle/runnerFovKick';
import { RUNNER_SIM_ID } from '../vehicles/RunnerVehicle/runnerSimSystem';
import { PHYSICS_EVENTS_SIM_ID, RAPIER_WORLD_SIM_ID } from '../physics/rapierWorldSimSystem';
import type { RapierBody } from '../physics/rapierTypes';
import { queryFlags } from '../config/queryFlags';
import { setDebugTap } from '../debug/debugTaps';
import { traceCounter, traceName } from '../debug/trace/traceProbe';
import { registerTraceWorker } from '../debug/trace/traceWorkers';
import { isScriptedInputMode } from '../input/scriptedRun';
import { getSimWorkerProxy } from '../sim/createSimWorkerProxy';
import { getBrowserRunContext } from '../sim/core/RunContext';
import hostUrl from '../sim/thread/simThreadHost.ts?worker&url';
import { parsePresentation, presentPose, type PresentedPose } from '../sim/thread/posePresenter';
import { SimThreadLink, type SimThreadPort } from '../sim/thread/simThreadLink';
import { SimThreadField as F, SimThreadFlag, type SimThreadConfig } from '../sim/thread/simThreadProtocol';
import { isGhostRecording } from '../systems/ghost/GhostRecorder';
import { liveSetPieceAt } from '../systems/map/liveChunkManager';
import { useGameStore } from '../systems/GameState';
import { getActiveConditions, getActiveLaunchHour, getActiveLoadoutId, getRunSession } from '../systems/journey/runSession';
import { getActiveUserRiver } from '../systems/map/userRiverSession';
import { getQualityPresetNow } from '../systems/session/sessionStore';
import { getLiveAssists } from '../systems/settings/accessRuntime';
import { VEHICLE_TUNER_SIM_ID } from '../systems/vehicle/vehicleTunerSimSystem';
import { getActiveMapId, getProceduralBaseSeed } from '../utils/runContext';
import type { VehicleRigidBodyRef } from './types';

const SIM_THREAD_PRIORITY = -95;

/** Wall time the sim thread has to build the run; a fetch that never ends in the worker reports no error. */
const START_DEADLINE_MS = 30_000;

/** The input sent this frame, and the newest input the frame's pose shows (verification/sim_thread_latency.mjs). */
const SENT_COUNTER = traceName('sim-thread sent');
const SHOWN_COUNTER = traceName('sim-thread shown');

/**
 * The systems that step the page's Rapier world. Other components register them on their own
 * mounts, in no order this one can count on, so they are dropped per frame.
 */
const LEFT_TO_THE_SIM = [RAPIER_WORLD_SIM_ID, PHYSICS_EVENTS_SIM_ID, RUNNER_SIM_ID, VEHICLE_TUNER_SIM_ID];

type Vec3 = { x: number; y: number; z: number };

/** The sim's body as the page sees it: a pose to read, and teleports forwarded. */
class MirrorBody implements VehicleRigidBodyRef {
  readonly pose: PresentedPose = { x: 0, y: 0, z: 0, seq: 0 };
  readonly velocity: Vec3 = { x: 0, y: 0, z: 0 };
  constructor(private readonly link: SimThreadLink) {}
  translation = (): Vec3 => ({ x: this.pose.x, y: this.pose.y, z: this.pose.z });
  linvel = (): Vec3 => ({ x: this.velocity.x, y: this.velocity.y, z: this.velocity.z });
  rotation = () => ({ x: 0, y: 0, z: 0, w: 1 });
  /** The page's water keeps a window on the body and pushes it; the sim's own water is what moves it. */
  applyImpulse = (): void => {};
  setTranslation = (at: Vec3): void => {
    Object.assign(this.pose, { x: at.x, y: at.y, z: at.z });
    this.link.teleport(at.x, at.y, at.z);
  };
  setLinvel = (v: Vec3): void => void Object.assign(this.velocity, { x: v.x, y: v.y, z: v.z });
  setAngvel = (): void => {};
}

interface Session {
  link: SimThreadLink;
  body: MirrorBody;
}

function runConfig(): SimThreadConfig {
  const session = getRunSession();
  return {
    mapId: session?.mapId ?? getActiveMapId(),
    launchHour: getActiveLaunchHour(),
    conditions: getActiveConditions(),
    seed: getProceduralBaseSeed(),
    quality: getQualityPresetNow(),
    river: getActiveUserRiver() ?? undefined,
    loadoutId: getActiveLoadoutId(),
    placedCacheIds: session?.placedCacheIds ?? [],
  };
}

/** Start the run on the sim worker: `onReady` or `onFail`, once, unless torn down first. Returns the teardown. */
function openSession(onReady: (session: Session) => void, onFail: (error: string) => void): () => void {
  let settled = false;
  let link: SimThreadLink | null = null;
  let untrace = () => {};
  const settle = (then: () => void) => {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    then();
  };
  const fail = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    // Too late to hand over: the page's own physics systems have left its SimCore.
    if (settled) console.error('[sim thread] the run stopped:', message);
    settle(() => onFail(message));
  };
  const deadline = setTimeout(() => fail(`no run after ${START_DEADLINE_MS / 1000} s`), START_DEADLINE_MS);
  getSimWorkerProxy()
    .then((proxy) => {
      if (settled) return;
      const channel = new MessageChannel();
      // Absolute: the worker would resolve a relative URL against its own script.
      proxy.post({ type: 'SIM_THREAD_CONNECT', port: channel.port2, hostUrl: new URL(hostUrl, document.baseURI).href }, [
        channel.port2,
      ]);
      const opened = new SimThreadLink(
        channel.port1 as SimThreadPort,
        { onReady: () => settle(() => onReady({ link: opened, body: new MirrorBody(opened) })), onError: fail },
        isScriptedInputMode(),
      );
      opened.start(runConfig());
      untrace = registerTraceWorker('sim thread', (port) => opened.connectTrace(port));
      link = opened;
    })
    .catch(fail);
  return () => {
    settle(() => {});
    untrace();
    link?.dispose();
  };
}

const presentation = parsePresentation(queryFlags().simThread);

/** Place the mirror from the newest answer (its pose is kept while there is none, after a teleport). */
function present({ link, body }: Session): number {
  const row = link.newest;
  if (!row) return 0;
  presentPose(presentation, row, link.clock, body.pose);
  body.velocity.x = row[F.VX]!;
  body.velocity.y = row[F.VY]!;
  body.velocity.z = row[F.VZ]!;
  return row[F.FLAGS]!;
}

const SimThreadRunner = forwardRef<VehicleRigidBodyRef>((_props, ref) => {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const [session, setSession] = useState<Session | null>(null);
  const [failed, setFailed] = useState(false);
  // Only the camera follow's and the FOV kick's parts of it are used here.
  const [state] = useState(() => {
    const made = createRunnerPhysicsState();
    made.stepScratch.noPointerLock = queryFlags().noPointerLock;
    return made;
  });

  useEffect(
    () =>
      openSession(setSession, (error) => {
        console.error('[sim thread] the runner steps on the main thread instead:', error);
        setSession(null);
        setFailed(true);
      }),
    [],
  );
  useEffect(() => {
    if (!session) return undefined;
    const { link } = session;
    setDebugTap('simThread', { presentation, folded: () => link.folded, snapshot: () => link.snapshot() });
    return () => setDebugTap('simThread', undefined);
  }, [session]);

  useImperativeHandle(ref, () => session?.body as VehicleRigidBodyRef, [session]);

  useFrame(({ camera: view }, delta) => {
    if (!session) return;
    const run = getBrowserRunContext();
    for (const id of LEFT_TO_THE_SIM) run.sim.unregister(id);
    const store = useGameStore.getState();
    // The run's clock starts with its ghost, which is also when a script's row 0 is due.
    if (!store.isPaused && isGhostRecording()) {
      const sent = session.link.send(run.input.readFrame(), view.quaternion, delta * getLiveAssists().gameSpeed);
      if (sent > 0) traceCounter(SENT_COUNTER, sent);
    }
    const flags = present(session);
    traceCounter(SHOWN_COUNTER, session.body.pose.seq);
    state.stepScratch.followCamera = (flags & SimThreadFlag.FOLLOW) !== 0;
    if ((flags & SimThreadFlag.WIPEOUT) !== 0 && !store.isWipeout) store.setIsWipeout(true);
  }, SIM_THREAD_PRIORITY);

  // RunnerVehicle's own frame, over the mirror.
  useFrame((_frame, delta) => {
    if (!session || !state.stepScratch.followCamera) return;
    syncRunnerCamera(camera, session.body as unknown as RapierBody, state);
    updateRunnerFovKick({
      camera,
      vel: session.body.velocity,
      dt: delta,
      fovState: state.fovState,
      inWaterfall: liveSetPieceAt(useGameStore.getState().currentSegmentIndex).kind === 'waterfall',
    });
  });

  return failed ? <RunnerVehicle ref={ref} /> : null;
});

export default SimThreadRunner;
