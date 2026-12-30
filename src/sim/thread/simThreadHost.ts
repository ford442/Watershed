/**
 * simThreadHost — a whole run on the sim worker (`?simThread=1`, #661 A).
 *
 * The run is `createHeadlessRun`'s, the one `pnpm campaign` steps in Node: SimCore, one
 * Rapier world, the shallow-water field on the worker's own `watershed_native`, the
 * treadmill. `step(row)` is the page's `SimCore.advance` with the page taken out: it adds
 * the row's seconds to an accumulator, runs whole fixed steps with the row's input and
 * camera, and writes the pose back into the row (simThreadProtocol.ts).
 *
 * The page's own field, router and tile builds keep running in the same worker beside it.
 *
 * This file is the entry of a bundle of its own (`?worker&url` in experience/SimThreadRunner.tsx),
 * which simWorker.ts imports into its realm by URL: it shares the worker's thread and WASM
 * module, and (once built) no module state. Nobody without `?simThread=` downloads any of it, and the
 * service worker does not precache it.
 */
import { SIM_DT, SIM_MAX_SUBSTEPS, STEP_EPSILON } from '../core/SimCore';
import { activeRun, enterRun, withRun } from '../core/runScope';
import { createHeadlessRun, type HeadlessRun } from '../headless/createHeadlessRun';
import { stepHeadless, type HeadlessInput } from '../headless/stepHeadless';
import { respawnHeadless } from '../headless/respawnHeadless';
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import { getRecordedSplitChecksums, getRecordedSplits } from '../../systems/ghost/SplitRecorder';
import { RunStepField as I } from '../../systems/runRecord/runStepLog';
import { traceEnd, traceName, traceStart } from '../../debug/trace/traceProbe';
import {
  SIM_THREAD_ROW,
  SimThreadField as F,
  SimThreadFlag,
  type SimThreadCommand,
  type SimThreadConfig,
  type SimThreadRealm,
  type SimThreadReply,
  type SimThreadSnapshot,
} from './simThreadProtocol';

/** One row answered: its steps, the water and the treadmill with them. */
const ROW_SPAN = traceName('sim-thread row');
/** The part of it that mounts segments and refreshes eroded beds. */
const MOUNT_SPAN = traceName('sim-thread mount');

const ZERO = { x: 0, y: 0, z: 0 };

export interface SimThreadHost {
  readonly run: HeadlessRun;
  /** Step the row's time with the row's input; the reply half is written over it. */
  step(row: Float64Array): void;
  teleport(x: number, y: number, z: number): void;
  snapshot(): SimThreadSnapshot;
  dispose(): void;
}

/** Build the run. `native` is the worker's module; without one the Node loader is used (tests). */
export async function createSimThreadHost(config: SimThreadConfig, native?: WatershedNativeModule): Promise<SimThreadHost> {
  const outer = activeRun();
  const run = await createHeadlessRun({ ...config, native, vehicle: 'runner' });
  // It leaves its run active. The dev server does not bundle, so there the worker's own commands
  // read the same runScope and need theirs back.
  enterRun(outer);
  const { body } = run;
  /** The row being stepped; `input` reads it. */
  let current: Float64Array = new Float64Array(SIM_THREAD_ROW);
  const pose = { x: 0, y: 0, z: 0, w: 1 };
  const input: HeadlessInput = {
    source: {
      id: 'scripted',
      poll(out) {
        out.moveX = current[I.MOVE_X]!;
        out.moveY = current[I.MOVE_Y]!;
        out.lookDX = current[I.LOOK_DX]!;
        out.lookDY = current[I.LOOK_DY]!;
        out.paddleL = current[I.PADDLE_L]!;
        out.paddleR = current[I.PADDLE_R]!;
        out.buttons = current[I.BUTTONS]!;
      },
      dispose() {},
    },
    look: () => null,
    pose() {
      pose.x = current[I.QX]!;
      pose.y = current[I.QY]!;
      pose.z = current[I.QZ]!;
      pose.w = current[I.QW]!;
      return pose;
    },
  };

  let ahead = 0;
  let previous = body.translation();
  let velocitySeq = 0;
  let positionSeq = 0;
  let previousSeq = 0;

  const writePose = (row: Float64Array, steps: number) => {
    const p = body.translation();
    const v = body.linvel();
    row[F.STEP] = run.ctx.sim.ctx.stepIndex;
    row[F.STEPS] = steps;
    row[F.AHEAD] = ahead;
    row[F.PX] = p.x;
    row[F.PY] = p.y;
    row[F.PZ] = p.z;
    row[F.VX] = v.x;
    row[F.VY] = v.y;
    row[F.VZ] = v.z;
    row[F.PREV_X] = previous.x;
    row[F.PREV_Y] = previous.y;
    row[F.PREV_Z] = previous.z;
    row[F.VELOCITY_SEQ] = velocitySeq;
    row[F.POSITION_SEQ] = positionSeq;
    row[F.PREV_SEQ] = previousSeq;
    const follow = run.runnerState?.stepScratch.followCamera ? SimThreadFlag.FOLLOW : 0;
    const wipeout = run.ctx.sim.ctx.game.state().isWipeout ? SimThreadFlag.WIPEOUT : 0;
    row[F.FLAGS] = follow | wipeout;
  };

  const stepRow = (row: Float64Array) => {
    current = row;
    ahead += Math.max(0, row[F.DT]!);
    let steps = 0;
    while (ahead >= SIM_DT - STEP_EPSILON && steps < SIM_MAX_SUBSTEPS) {
      ahead -= SIM_DT;
      previous = body.translation();
      previousSeq = positionSeq;
      positionSeq = velocitySeq;
      velocitySeq = row[F.SEQ]!;
      // `stepHeadless` would mount what the step queued itself; here that gets a span of its own.
      stepHeadless(run, 1, input, { commitEvery: Number.POSITIVE_INFINITY });
      const traced = run.dirty ? traceStart() : 0;
      run.commit();
      traceEnd(MOUNT_SPAN, traced);
      steps += 1;
    }
    // A backlog past the clamp is dropped, as SimCore.advance drops it.
    if (steps === SIM_MAX_SUBSTEPS) ahead = 0;
    writePose(row, steps);
  };

  return {
    run,
    step(row) {
      const traced = traceStart();
      withRun(run.ctx.run, () => stepRow(row));
      traceEnd(ROW_SPAN, traced);
    },
    teleport(x, y, z) {
      withRun(run.ctx.run, () => {
        if (run.ctx.sim.ctx.game.state().isWipeout) respawnHeadless(run);
        body.setTranslation({ x, y, z }, true);
        body.setLinvel(ZERO, true);
        body.setAngvel(ZERO, true);
        previous = body.translation();
      });
    },
    snapshot: () =>
      withRun(run.ctx.run, () => {
        const p = body.translation();
        return {
          stepIndex: run.ctx.sim.ctx.stepIndex,
          splits: getRecordedSplits().map((s): [number, number] => [s.segmentIndex, s.tMs]),
          checksums: [...getRecordedSplitChecksums()],
          position: [p.x, p.y, p.z],
        };
      }),
    dispose: () => run.dispose(),
  };
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Answer `port` until CLOSE. A failure is an ERROR; the page then steps the runner itself. */
function serveSimThread(port: MessagePort, native: WatershedNativeModule | null): void {
  const reply = (message: SimThreadReply, transfer: Transferable[] = []) => port.postMessage(message, transfer);
  let host: SimThreadHost | null = null;
  let closed = false;

  const start = async (config: SimThreadConfig) => {
    if (!native) throw new Error('watershed_native is not loaded in the sim worker');
    const built = await createSimThreadHost(config, native);
    if (closed) {
      built.dispose();
      return;
    }
    host = built;
    // The spawn pose: a row with no time in it steps nothing.
    const row = new Float64Array(SIM_THREAD_ROW);
    host.step(row);
    reply({ type: 'READY', row }, [row.buffer]);
  };

  const handle = (command: SimThreadCommand) => {
    switch (command.type) {
      case 'START':
        start(command.config).catch((error: unknown) => reply({ type: 'ERROR', error: messageOf(error) }));
        return;
      case 'STEP':
        host?.step(command.row);
        reply({ type: 'FRAME', row: command.row }, [command.row.buffer]);
        return;
      case 'TELEPORT':
        host?.teleport(command.x, command.y, command.z);
        return;
      case 'SNAPSHOT':
        if (host) reply({ type: 'SNAPSHOT', id: command.id, snapshot: host.snapshot() });
        return;
      case 'TRACE_CONNECT':
        void import('../../debug/trace/traceWorkerSide').then((m) => m.attachWorkerTrace(command.port));
        return;
      case 'CLOSE':
        closed = true;
        port.close();
        host?.dispose();
        return;
    }
  };

  port.onmessage = (event: MessageEvent<SimThreadCommand>) => {
    try {
      handle(event.data);
    } catch (error) {
      reply({ type: 'ERROR', error: messageOf(error) });
    }
  };
}

(globalThis as SimThreadRealm).serveSimThread = serveSimThread;
