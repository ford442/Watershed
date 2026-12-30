/**
 * splashSimSystem.ts — what a body does to the water it is in, as a SimCore system (#682 B1).
 *
 * Entering the water, leaving it and moving through it push the shallow-water field
 * (`injectSWEDisturbance`), and the hull feels that field, so this is gameplay. It lived in
 * SplashSystem.tsx, tangled with the particles, and in a headless copy. Now the system decides,
 * and says so with `water-contact`; SplashSystem draws it.
 *
 * Order 101: after the water (100), so a disturbance is in the field from the next step on.
 *
 * Foam draws two numbers from the run's stream every eligible step, whatever they decide, so the
 * stream does not depend on what was drawn.
 */
import type { SimSystem } from '../../sim/core/SimCore';
import { WATER_LEVEL } from '../../constants/game';
import { gameEvents } from '../events/GameEvents';
import { injectSWEDisturbance } from './SWEHeightField';
import { detectWaterContactEdge, isFoamEligible } from './splashSpawnMath';

export const SPLASH_SIM_ORDER = 101;
export const SPLASH_SIM_ID = 'splash';

/** The channel a body can be in the water of, about x = 0 (m). */
const WATER_HALF_WIDTH = 6;

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SplashSimBinding {
  getBody(): { translation(): Vec3; linvel?(): Vec3 } | null;
}

/** Below the water line, in the channel. */
export function isBodyInWater(pos: Readonly<Vec3>): boolean {
  return pos.y < WATER_LEVEL && Math.abs(pos.x) < WATER_HALF_WIDTH;
}

export function createSplashSimSystem(binding: SplashSimBinding): SimSystem {
  let wasInWater = false;
  return {
    id: SPLASH_SIM_ID,
    order: SPLASH_SIM_ORDER,
    step(ctx) {
      const body = binding.getBody();
      if (!body) return;
      const { x, y, z } = body.translation();
      const vel = body.linvel?.();
      const speed = vel ? Math.sqrt(vel.x ** 2 + vel.z ** 2) : 0;
      const inWater = isBodyInWater({ x, y, z });
      const edge = detectWaterContactEdge(wasInWater, inWater);
      wasInWater = inWater;

      if (edge === 'entry') {
        injectSWEDisturbance(x, z, 2.2, 0.55);
        gameEvents.emit('water-contact', { kind: 'entry', x, z });
      } else if (edge === 'exit') {
        injectSWEDisturbance(x, z, 1.4, 0.28);
        gameEvents.emit('water-contact', { kind: 'exit', x, z });
      } else if (isFoamEligible(inWater, speed)) {
        const foamRoll = ctx.rng();
        const disturbRoll = ctx.rng();
        if (foamRoll >= 0.1 * speed) return;
        if (disturbRoll < 0.15) injectSWEDisturbance(x, z, 0.9, 0.08);
        gameEvents.emit('water-contact', { kind: 'foam', x, z });
      }
    },
  };
}
