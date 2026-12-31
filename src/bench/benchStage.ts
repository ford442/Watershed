/**
 * benchStage.ts — the benchmark's hands on the live game: the `BenchHost` that `benchRun` drives (#683 A).
 *
 * The page is an ordinary run (display-driven frame loop, water in the sim worker), because a
 * scripted one does its water on the main thread and would report a CPU cost no player pays. Only
 * the body and the camera are held: each fixed step puts the body on the pose's flight before the
 * vehicle's own step, and each frame points the camera after the vehicle's follow has run, so the
 * treadmill, the water window and the LOD all follow the flight as they follow a player.
 */
import type { RefObject } from 'react';
import { _roots, addAfterEffect, type RenderCallback, type RootStore } from '@react-three/fiber';
import type { PerspectiveCamera } from 'three';
import { VEHICLE_FOLLOW_PRIORITY } from '../constants/framePriority';
import { setAaTierHold } from '../components/postProcessing/postFrameParams';
import { getDebugTap } from '../debug/debugTaps';
import type { VehicleRigidBodyRef } from '../experience/types';
import { isTreadmillSettled } from '../experience/runClock/treadmillSettled';
import type { MapRegistryId } from '../maps/registry';
import { getFrameWork } from '../rendering/frameWork';
import { liveProgramCount } from '../rendering/programCount';
import { getSceneRenderer } from '../rendering/sceneRendererSlot';
import { runSimCore } from '../sim/core/SimCore';
import { getSegmentFrames } from '../systems/map/segmentFrames';
import { useSessionStore } from '../systems/session/sessionStore';
import { NO_ASSISTS } from '../systems/settings/access';
import { setLiveAssists } from '../systems/settings/accessRuntime';
import { resetWeatherDirector } from '../systems/weather/weatherDirector';
import type { StartRun } from '../ui/useGamePhase';
import { createFlight, type BenchView } from './benchFlight';
import { BENCH_LAUNCH_WEATHER, BENCH_LEG_SEC, BENCH_WEATHER, type BenchPose, type BenchTiming } from './benchPlan';
import type { BenchHost } from './benchRun';
import type { BenchFrame } from './benchStats';

export interface BenchPageControls {
  start: StartRun;
  quit: () => void;
}

/** Just before the vehicle's step (95). */
const BODY_ORDER = 94;
/** The body rides this far over the centreline, clear of the bed and its rocks. */
const BODY_LIFT = 1;
const FOV = 75;
/** After the camera shake is lent to the picture (0.25) and before anything borrows the view (0.5). */
const PICTURE_PRIORITY = 0.3;
const LAUNCH_HOUR = 11;
/** Give up on reaching a pose. */
const TRAVEL_TIMEOUT_MS = 120_000;

// run-state: session — the world hook hands over the page's vehicle each time it mounts
let vehicle: RefObject<VehicleRigidBodyRef | null> = { current: null };

export function setBenchVehicle(ref: RefObject<VehicleRigidBodyRef | null>): void {
  vehicle = ref;
}

function gameRoot(): RootStore {
  for (const { store } of _roots.values()) return store;
  throw new Error('no renderer');
}

export function createBenchStage(page: BenchPageControls, timing: BenchTiming): BenchHost {
  const root = gameRoot();
  const session = () => useSessionStore.getState();
  let map: MapRegistryId | null = null;
  /** Where the camera is now; null leaves it to the game. */
  let view: BenchView | null = null;
  let flight: ((seconds: number) => BenchView) | null = null;
  let flightSec = 0;
  /** On the way to a pose: the segment to reach. */
  let bound: number | null = null;
  let interruptions = 0;
  let lastFrameAt = -1;
  let waiting: { resolve: (frame: BenchFrame) => void; reject: (reason: Error) => void } | null = null;

  // The preset change is what is measured: no 90 frames of the last preset's anti-aliasing first.
  setAaTierHold(1);
  document.addEventListener('visibilitychange', () => {
    interruptions += 1;
    lastFrameAt = -1;
  });

  /** On the way: the start of the segment wanted, or as near to it as the treadmill has come. */
  function approach(segment: number): BenchView | null {
    const frames = getSegmentFrames();
    const newest = frames.reduce((max, f) => Math.max(max, f.index), -Infinity);
    return createFlight({ fromT: 0.1, eye: 3, look: 'downstream' }, Math.min(segment, newest), frames, 1)?.(0) ?? null;
  }

  const aim = () => {
    if (!view) return;
    const camera = root.getState().camera as PerspectiveCamera;
    camera.position.set(...view.eye);
    camera.lookAt(...view.target);
    if (camera.fov !== FOV) {
      camera.fov = FOV;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
  };
  const subscribe = (priority: number, current: RenderCallback) =>
    root.getState().internal.subscribe({ current }, priority, root);
  subscribe(VEHICLE_FOLLOW_PRIORITY + 1, (_, delta) => {
    if (flight) {
      flightSec += Math.min(delta, 0.25);
      view = flight(flightSec);
    } else if (bound !== null) {
      view = approach(bound);
    }
    aim();
  });
  // The falls shake the camera, by when the run reached them: every cell gets the same view.
  subscribe(PICTURE_PRIORITY, aim);

  addAfterEffect((now) => {
    const frameMs = lastFrameAt < 0 ? 0 : now - lastFrameAt;
    lastFrameAt = now;
    if (!waiting) return;
    const { resolve, reject } = waiting;
    // The Canvas was remounted (a lost context or device): this stage holds the old one.
    if (gameRoot() !== root) {
      waiting = null;
      reject(new Error('renderer replaced'));
      return;
    }
    if (frameMs <= 0) return;
    waiting = null;
    const work = getFrameWork();
    resolve({ frameMs, cpuMs: work.cpuWorkMs, gpuMs: work.gpuMs });
  });

  runSimCore().register({
    id: 'bench-body',
    order: BODY_ORDER,
    step: () => {
      const body = vehicle.current;
      if (!body || !view) return;
      const [x, y, z] = view.body;
      const [vx, vy, vz] = view.velocity;
      body.setTranslation({ x, y: y + BODY_LIFT, z }, true);
      body.setLinvel({ x: vx, y: vy, z: vz }, true);
    },
  });

  const frame = () =>
    new Promise<BenchFrame>((resolve, reject) => {
      waiting = { resolve, reject };
    });

  /** Draw until `done` has held for `still` frames. */
  async function until(what: string, done: () => boolean, still = 1): Promise<void> {
    let waited = 0;
    for (let held = 0; held < still; held = done() ? held + 1 : 0) {
      waited += Math.min((await frame()).frameMs, 1000);
      if (waited > TRAVEL_TIMEOUT_MS) throw new Error(`timed out: ${what}`);
    }
  }

  async function open(next: MapRegistryId): Promise<void> {
    if (map !== null) {
      page.quit();
      await until('unmount', () => getSegmentFrames().length === 0 && !vehicle.current);
    }
    map = next;
    page.start(next, {
      launchHour: LAUNCH_HOUR,
      conditions: { weatherScript: BENCH_LAUNCH_WEATHER },
      placedCacheIds: [],
      journeyMode: 'single',
    });
    await until('mount', () => vehicle.current !== null && isTreadmillSettled());
    // The body is held where a player would drown or be swept off: nothing may end this run.
    setLiveAssists({ ...NO_ASSISTS, nonLethal: true });
  }

  return {
    async goTo(pose: BenchPose) {
      flight = null;
      view = null;
      bound = null;
      if (map !== pose.map) await open(pose.map);
      resetWeatherDirector(BENCH_WEATHER[pose.weather]);
      bound = pose.segment;
      let newest = -1;
      await until(
        pose.id,
        () => {
          const last = getSegmentFrames().at(-1)?.index ?? -1;
          const still = last === newest && last > pose.segment && isTreadmillSettled();
          newest = last;
          return still;
        },
        timing.stillFrames,
      );
      // Its water has to run down from the window's edge.
      for (let waited = 0; waited < timing.arriveMs; ) waited += (await frame()).frameMs;
      flight = createFlight(pose, pose.segment, getSegmentFrames(), BENCH_LEG_SEC);
      if (!flight) throw new Error(`no segment for ${pose.id}`);
      flightSec = 0;
      bound = null;
    },
    setPreset: (quality) => session().setSettings({ quality }),
    setRenderScale: (scale) => session().setRenderScale(scale),
    restartFlight: () => {
      flightSec = 0;
    },
    frame,
    programs: () => liveProgramCount(getSceneRenderer()),
    interruptions: () => interruptions,
    picture: () => {
      const { width, height } = root.getState().gl.domElement;
      return { width, height, aa: getDebugTap('postAaTier') ?? 'none' };
    },
  };
}
