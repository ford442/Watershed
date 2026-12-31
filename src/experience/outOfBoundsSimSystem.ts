/**
 * outOfBoundsSimSystem.ts — a player who left the canyon wipes out, as a SimCore system (#682 B1).
 *
 * The envelope is the segment's own (its authored `safeZone`, else margins about its centreline)
 * for whatever is on foot, and depth under the surface it floats on for a boat. The runner's step
 * has its own check on its own body (`triggerOutOfBoundsWipeout`, the same one path); this one
 * holds for every vehicle.
 *
 * Last of the sim's systems: it judges where the step left the body, on the segments and the water
 * that step had. Paused or not, as the frame hook it replaces did.
 */
import type { SimSystem } from '../sim/core/SimCore';
import type { SegmentEnvelope } from '../systems/map/segmentFrames';
import { getVehicleWaterLevel } from '../systems/water/vehicleWaterDatum';
import {
  isFiniteVec3,
  resolveActiveEnvelopeInto,
  resolveActiveRaftEnvelope,
  triggerOutOfBoundsWipeout,
} from '../vehicles/RunnerVehicle/hooks/runnerAirControl';
import { VEHICLES } from '../vehicles/registry';
import type { SimDebugStages } from './simSystems';

export const OUT_OF_BOUNDS_SIM_ORDER = 110;

/** The vehicle's body, as far as the rules of a run read it. */
export interface PlayerBody {
  translation(): { x: number; y: number; z: number };
  linvel(): { x: number; y: number; z: number };
}

export function createOutOfBoundsSimSystem(debug: SimDebugStages, getBody: () => PlayerBody | null): SimSystem {
  /** Rewritten each step (no per-step object, #521 D). */
  const envelopeOut: SegmentEnvelope = { yMin: 0, yMax: 0, segmentIndex: null, authored: false };
  return {
    id: 'out-of-bounds',
    order: OUT_OF_BOUNDS_SIM_ORDER,
    step(ctx) {
      if (!debug.isStageEnabled('stateManagement')) return;
      const game = ctx.game.state();
      if (game.isWipeout) return;
      const pos = getBody()?.translation();
      if (!pos || !isFiniteVec3(pos)) return;
      try {
        const envelope = VEHICLES[game.vehicleType].floats
          ? resolveActiveRaftEnvelope(pos, getVehicleWaterLevel())
          : resolveActiveEnvelopeInto(envelopeOut, pos);
        if (pos.y < envelope.yMin || pos.y > envelope.yMax) triggerOutOfBoundsWipeout(game, envelope);
      } catch (error) {
        debug.setStageFailure('stateManagement', error);
      }
    },
  };
}
