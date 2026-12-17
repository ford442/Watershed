/**
 * stepHeadless.ts — advance a headless run frame by frame (#556 B.2).
 *
 * The page advances a scripted run with `stepScripted(n)` (input/scriptedRun.ts):
 * n times, R3F's `advance(simTimeSec + ε)` runs the frame's `useFrame`
 * subscribers in priority order. This is that frame, without R3F:
 *
 *   −100  input hub tick (+ the script's camera look)
 *   −90   SimCore: sample the world into ctx, one fixed step (weather … score,
 *         the Rapier world, the runner or the raft, the vehicle tuner)
 *   0     the vehicle's camera follow · the water field and its forces · the
 *         splash disturbances · the treadmill (segment entry, generation) ·
 *         the lifecycle's HUD mirror and out-of-bounds check
 *
 * R3F's clock is reproduced too: frame n's timestamp is `simTimeSec + 1e-6`
 * (the page's ACCUMULATOR_BIAS_SEC), its delta the difference of consecutive
 * timestamps, its `elapsedTime` the timestamp — the numbers WaterForceSystem
 * hands the SWE step and its turbulence phase.
 *
 * Where a page frame would wait for React to commit (a treadmill append mounts
 * its segment's collider and bed; an erosion refresh remeshes a hull), a
 * headless step applies it at the end of the frame by default
 * (`commitEvery: 1`, what a real 60 Hz game does). The page's browser smokes
 * step 60 frames inside one JS task, so React commits between those batches,
 * not between frames: pass `commitEvery: 60` to reproduce that cadence.
 *
 * Each call runs inside the run's own context (#593): its core, its hub, its
 * store and every module slot are the run's, so runs step interleaved in one
 * process — frame by frame if you like — and never see each other's state.
 * The run stepped last stays the active one; read another's state with
 * `readHeadless(run, fn)`.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { INPUT_FIXED_DT_MS } from '../../input/InputFrame';
import type { InputSource } from '../../input/InputHub';
import { ScriptedSource, type InputScript } from '../../input/sources/ScriptedSource';
import { enterRun, withRun } from '../core/runScope';
import { batchFrameUpdate, runGameStore } from '../../systems/GameState';
import { sampleSimContext, type SimSampleInputs } from '../../experience/simContextSample';
import {
  resolveActiveEnvelopeInto,
  resolveActiveRaftEnvelope,
  triggerOutOfBoundsWipeout,
} from '../../vehicles/RunnerVehicle/hooks/runnerAirControl';
import { syncRunnerCamera } from '../../vehicles/RunnerVehicle/runnerCameraSync';
import { syncRaftCamera } from '../../vehicles/RaftVehicle/raftCameraSync';
import { getVehicleWaterLevel } from '../../systems/water/vehicleWaterDatum';
import { getComfort } from '../../systems/settings/comfortRuntime';
import type { SegmentEnvelope } from '../../systems/map/segmentFrames';
import type { RapierBody } from '../../physics/rapierTypes';
import type { HeadlessRun } from './createHeadlessRun';
import type { RunStepQuaternion } from '../../systems/runRecord/runStepLog';

/** `scriptedRun.ts`'s bias: a hair over zero so frame deltas are never a hair under one step. */
const ACCUMULATOR_BIAS_SEC = 1e-6;

/** An input the hub polls, plus the camera heading it holds (the page's scripted look). */
export interface HeadlessInput {
  readonly source: InputSource;
  /** Camera `[yaw, pitch]` the input holds this frame, or null to leave the camera alone. */
  look(): readonly [number, number] | null;
  /**
   * The camera's exact orientation this frame, or null — a `.wsrun` replay (verify/): the
   * quaternion the recorded step read, set as is (a yaw / pitch round trip need not give it back).
   * When given and non-null it wins over `look()`.
   */
  pose?(): RunStepQuaternion | null;
}

/** A script (the page's `?input=script:` / `?replay=` shape) as a headless input, live from frame 0. */
export function scriptedHeadlessInput(script: InputScript): HeadlessInput {
  const source = new ScriptedSource(script, () => true);
  const heading: [number, number] = [0, 0];
  return {
    source,
    look() {
      const row = source.currentLook();
      if (row) return row;
      if (script.headingYaw === undefined) return null;
      heading[0] = script.headingYaw;
      return heading;
    },
  };
}

export interface StepHeadlessOptions {
  /** Apply queued treadmill / erosion mounts every this many frames (default 1; the browser smokes' cadence is 60). */
  commitEvery?: number;
}

// run-state: scratch — written before every read, inside one call
const lifecycleEnvelope: SegmentEnvelope = { yMin: 0, yMax: 0, segmentIndex: null, authored: false };
// run-state: scratch — every field written before sampleSimContext reads it
const sample = {} as SimSampleInputs;

/**
 * Advance `frames` sim frames and return `frames`. A run that finishes the map
 * or wipes out is not a stop here: the caller reads `run.finish` and the store
 * (the page pauses on a finish; so does this, through `ctx.paused`).
 */
export function stepHeadless(run: HeadlessRun, frames: number, input?: HeadlessInput, options: StepHeadlessOptions = {}): number {
  const n = withRun(run.ctx.run, () => stepFrames(run, frames, input, options));
  // The run stepped last is the active one (a single-run test reads its modules directly).
  enterRun(run.ctx.run);
  return n;
}

/** `fn` with `run`'s state active: its splits, its store, its recorders. */
export function readHeadless<R>(run: HeadlessRun, fn: () => R): R {
  return withRun(run.ctx.run, fn);
}

function stepFrames(run: HeadlessRun, frames: number, input: HeadlessInput | undefined, options: StepHeadlessOptions): number {
  const n = Math.max(0, Math.floor(frames));
  const commitEvery = Math.max(1, Math.floor(options.commitEvery ?? 1));
  const { sim, input: hub } = run.ctx;
  const store = runGameStore(run.ctx.run).hook;
  if (input && run.input !== input.source) {
    hub.registerSource(input.source);
    run.input = input.source;
  }
  const dtSec = INPUT_FIXED_DT_MS / 1000;
  const body = run.body as unknown as RapierBody;
  const wasScripted = sim.isScripted();
  sim.setScripted(true);
  try {
    for (let i = 0; i < n; i += 1) {
      const clock = run.clock;
      clock.simTimeSec += dtSec;
      const timestamp = clock.simTimeSec + ACCUMULATOR_BIAS_SEC;
      const delta = timestamp - clock.elapsed;
      clock.elapsed = timestamp;
      clock.frame += 1;

      // −100: the input hub, then the script's camera.
      hub.tick(delta * 1000, clock.frame);
      const pose = input?.pose?.() ?? null;
      const look = pose ? null : (input?.look() ?? null);
      if (pose) {
        run.camera.quaternion.set(pose.x, pose.y, pose.z, pose.w);
        run.camera.updateMatrixWorld();
      } else if (look) {
        run.camera.rotation.set(look[1], look[0], 0, 'YXZ');
        run.camera.updateMatrixWorld();
      }

      // −90: SimCore (one fixed step in scripted mode).
      const state = store.getState();
      sample.input = hub.readFrame();
      sample.isPaused = state.isPaused;
      sample.currentSegmentIndex = state.currentSegmentIndex;
      sample.isRaft = run.vehicle === 'raft';
      sample.camera = run.camera;
      sample.body = run.body as unknown as SimSampleInputs['body'];
      sampleSimContext(sim.ctx, sample);
      sim.advance(delta);

      // 0: the vehicle's camera follow: the runner's once its step reached the camera stage; the
      // raft's every frame (useRaftControls' useFrame).
      if (run.raftCamera) syncRaftCamera(run.camera, run.swimmer?.swimmer() ?? body, run.raftCamera, getComfort());
      else if (run.runnerState.stepScratch.followCamera) syncRunnerCamera(run.camera, body, run.runnerState);

      // 0: the water — field and forces, then the splash disturbances the next frame's field takes.
      run.water.frame(delta, timestamp);
      run.water.splash(body);

      // 0: the treadmill, on the camera the follow just moved.
      const { x, y, z } = run.camera.position;
      const finite = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
      if (finite && sim.ctx.camera.sane) {
        const result = run.chunk.update(z);
        if (result.poolChanged) run.dirty = true;
      }

      // 0: the lifecycle's mirror and out-of-bounds check.
      lifecycleFrame(store, body, run.vehicle === 'raft');

      if (clock.frame % commitEvery === 0) run.commit();
    }
  } finally {
    sim.setScripted(wasScripted);
  }
  return n;
}

function lifecycleFrame(store: ReturnType<typeof runGameStore>['hook'], body: RapierBody, isRaft: boolean): void {
  const vel = body.linvel();
  const pos = body.translation();
  const velOk = Number.isFinite(vel.x) && Number.isFinite(vel.z);
  const posOk = Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z);
  if (!velOk) return;
  const speed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
  batchFrameUpdate({ x: posOk ? pos.x : 0, y: posOk ? pos.y : 0, z: posOk ? pos.z : 0 }, speed, store.getState().currentSegmentIndex);
  store.getState().setDistance(Math.floor((posOk ? Math.abs(pos.z) : 0) * 0.5));
  if (posOk && !store.getState().isWipeout) {
    // A raft's envelope is depth under the surface it floats on (useExperienceLifecycle).
    const envelope = isRaft ? resolveActiveRaftEnvelope(pos, getVehicleWaterLevel()) : resolveActiveEnvelopeInto(lifecycleEnvelope, pos);
    if (pos.y < envelope.yMin || pos.y > envelope.yMax) triggerOutOfBoundsWipeout(store.getState(), envelope);
  }
}
