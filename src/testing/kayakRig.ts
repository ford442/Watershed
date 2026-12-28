/**
 * kayakRig.ts — test support: the kayak's real Rapier body and real step on synthetic water
 * (a flat sheet at y 0 and whatever surface velocity a test gives it). No river, no boulders
 * built: the test's field is the boulder.
 */
import { PHYSICS } from '../constants/game';
import { createInputFrame, type InputFrame } from '../input/InputFrame';
import type { Rapier } from '../physics/rapierModule';
import type { SimContext } from '../sim/core/SimCore';
import { createRun, withRun } from '../sim/core/runScope';
import { createKayakBody } from '../vehicles/KayakVehicle/kayakBody';
import { createKayakSimSystem } from '../vehicles/KayakVehicle/kayakSimSystem';
import { kayakRunState } from '../vehicles/KayakVehicle/kayakState';

export interface SyntheticFlow {
  /** The surface velocity at (x, z): +u toward +x, +w toward +z (downstream is −z). */
  (x: number, z: number): { u: number; w: number };
}

export interface KayakStart {
  x: number;
  z: number;
  /** Yaw (rad): 0 points downstream, π upstream, positive turns the bow toward −x. */
  yaw?: number;
  vx?: number;
  vz?: number;
}

export function createKayakRig(rapier: Rapier, flow: SyntheticFlow, start: KayakStart) {
  const run = createRun('kayak-rig');
  const world = new rapier.World({ x: 0, y: PHYSICS.GRAVITY, z: 0 });
  world.timestep = 1 / 60;
  const body = createKayakBody(rapier, world);
  const yaw = start.yaw ?? 0;
  body.setTranslation({ x: start.x, y: 0, z: start.z }, true);
  body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
  body.setLinvel({ x: start.vx ?? 0, y: 0, z: start.vz ?? 0 }, true);

  const system = createKayakSimSystem({
    getBody: () => body,
    addBoulder: () => () => {},
    frameOf: () => null,
    sheetAt: () => 0,
  });

  const input: InputFrame = createInputFrame();
  const game = { isPaused: false, isWipeout: false };
  const ctx = {
    run,
    input,
    segmentIndex: 0,
    water: {
      launchHour: 0,
      hydroEvents: [],
      stageAt: () => 0,
      flowAt: (x: number, z: number, out: { u: number; w: number }) => {
        const f = flow(x, z);
        out.u = f.u;
        out.w = f.w;
        return true;
      },
    },
    game: { state: () => game },
  } as unknown as SimContext;

  return {
    input,
    /** Step the world, then the kayak, as SimCore orders them. */
    step(frames: number): void {
      withRun(run, () => {
        for (let i = 0; i < frames; i += 1) {
          world.step();
          system.step(ctx, 1 / 60);
        }
      });
    },
    pose() {
      const p = body.translation();
      const v = body.linvel();
      const q = body.rotation();
      return {
        x: p.x,
        y: p.y,
        z: p.z,
        vx: v.x,
        vz: v.z,
        speed: Math.hypot(v.x, v.z),
        yaw: Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)),
      };
    },
    state: () => kayakRunState(run),
    dispose(): void {
      withRun(run, () => system.dispose());
      world.free();
    },
  };
}
