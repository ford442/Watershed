/**
 * SimCoreTick — drives SimCore from the R3F frame loop (#521 A).
 *
 * Null component mounted once inside the Canvas, next to the other ticks. At
 * useFrame priority −90 — after the input hub (−100) has produced this frame's
 * InputFrame, before the sun placement (−85) and every default-priority
 * subscriber (the raft, TrackManager, the runner's camera follow) — it samples
 * what the sim reads of the world into the page run's `SimCore.ctx`, binds the run state
 * (`ctx.game`, the store), then feeds the frame's delta to the core. The
 * Rapier world and the runner step inside the core (`physics-world`,
 * `vehicle-runner`; #556 A).
 *
 * Priority −90 used to belong to WeatherDirectorTick; the weather director is
 * now a SimCore system, so the slot is the core's.
 *
 * The sample is taken before the vehicle's own step this frame, from a body no
 * step has moved since the last one: the numbers are what the vehicle itself
 * reads at the top of its step. A scripted / replay page (`?input=script:` /
 * `?replay=`) steps only through `stepScripted(n)` (input/scriptedRun.ts),
 * which holds the core in scripted mode while it advances n R3F frames, so
 * those frames are n SimCore steps.
 */
import { useEffect, useMemo, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import type { DebugStageController } from '../debug/debugStages';
import { getBrowserRunContext } from '../sim/core/RunContext';
import { useGameStore } from '../systems/GameState';
import { sampleSweFlowAt, sampleSweStage } from '../systems/water/sweStageProbe';
import type { VehicleRigidBodyRef } from './types';
import { createSimSystems } from './simSystems';
import { listenForSegmentEntry } from './segmentEntry';
import { listenForRunRewards } from './runRewards';
import { listenForPortage } from './portageRules';
import { listenForExpedition } from './expeditionRules';
import { storeSimGame, tapSimDebug } from './simGameBinding';
import { sampleSimContext, type SimSampleInputs } from './simContextSample';
import { getLiveAssists } from '../systems/settings/accessRuntime';
import { traceEnd, traceName, traceStart } from '../debug/trace/traceProbe';
import { levelsReady } from '../maps/levelStore';
import { VEHICLES } from '../vehicles/registry';

/** The tick as a whole; each system's step is its own child span (SimCore.ts). */
const SIM_TICK_SPAN = traceName('sim-core');

export const SIM_CORE_PRIORITY = -90;

/** The frame's sample argument, rewritten each frame (no per-frame object, #521 D). */
const sample = {} as SimSampleInputs;

export interface SimCoreTickProps {
  debug: DebugStageController;
  vehicleRef: RefObject<VehicleRigidBodyRef | null>;
}

export function SimCoreTick({ debug, vehicleRef }: SimCoreTickProps): null {
  // Only what the systems read (SimDebugStages). The controller object itself is
  // new whenever any stage reports loading / success (its `stageRuntime`); keyed
  // on it, every SimCore system was unregistered and rebuilt on each report, and
  // a system that keeps its state in itself — the hazards' lifecycles (#578 A) —
  // went back to dormant every second. These two change only when a stage is
  // toggled (`?debug=1`).
  const { isStageEnabled, setStageFailure } = debug;
  // The page's run (#593): its core, its bus, its hub. The page holds exactly one.
  const run = useMemo(getBrowserRunContext, []);
  useEffect(() => {
    const { sim, events } = run;
    const offs = createSimSystems({ isStageEnabled, setStageFailure }, () => vehicleRef.current).map((system) =>
      sim.register(system),
    );
    if (isStageEnabled('stateManagement')) {
      offs.push(listenForSegmentEntry(run.run), listenForRunRewards(run.run), listenForPortage(run.run), listenForExpedition(run.run));
    }
    sim.ctx.water.stageAt = sampleSweStage;
    sim.ctx.water.flowAt = sampleSweFlowAt;
    sim.ctx.game = storeSimGame;
    sim.ctx.debug = tapSimDebug;
    const offReset = events.on('watershed-run-reset', () => sim.reset());
    return () => {
      offReset();
      for (const off of offs) off();
    };
  }, [run, isStageEnabled, setStageFailure, vehicleRef]);

  useFrame((state, delta) => {
    // The step reads the run map's level. Until its chunk lands there is no run to step (App's
    // bootReady), only the menu's frames.
    if (!levelsReady()) return;
    // A restart drops the page's run before React takes this mount down with it: a frame between
    // the two is no one's.
    if (run.run.disposed) return;
    const traced = traceStart();
    const store = useGameStore.getState();
    sample.input = run.input.readFrame();
    sample.isPaused = store.isPaused;
    sample.currentSegmentIndex = store.currentSegmentIndex;
    sample.floats = VEHICLES[store.vehicleType].floats;
    sample.camera = state.camera;
    sample.body = vehicleRef.current;
    sampleSimContext(run.sim.ctx, sample);
    // Game speed (#558 D.1): SimCore's fixed step stays 1/60 s; a slower game
    // feeds it less time per frame. Scripted / replay runs step once per frame
    // whatever the delta, so they are untouched.
    run.sim.advance(delta * getLiveAssists().gameSpeed);
    traceEnd(SIM_TICK_SPAN, traced);
  }, SIM_CORE_PRIORITY);

  return null;
}
