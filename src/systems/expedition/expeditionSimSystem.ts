/**
 * expeditionSimSystem — SimCore's `expedition` system: the entry-side facade (#684 B).
 *
 * Order 47: after survival (40) has integrated this step's cold and the hazards (45) have added
 * theirs, before scoring (90) and the vehicle's own step (95); it reads where the last step left
 * the vehicle, as they do.
 *
 * Lazy as the lessons are, but settled earlier: an expedition's level comes out of the runtime, so
 * no expedition starts before it is loaded (`loadExpedition`, `isExpeditionReady`).
 */
import type { SimSystem } from '../../sim/core/SimCore';
import type { Run } from '../../sim/core/runScope';
import { lazyModule } from '../../utils/lazyModule';
import { getExpeditionView } from './expeditionRun';
import type { ExpeditionStepper } from './expeditionRuntime';

export const EXPEDITION_SIM_ORDER = 47;

/** The rules, the generator and its tables: one chunk. */
export const expeditionRuntime = lazyModule(() => import('./expeditionRuntime'));

export function createExpeditionSimSystem(): SimSystem {
  let stepper: ExpeditionStepper | null = null;
  return {
    id: 'expedition',
    order: EXPEDITION_SIM_ORDER,
    step(ctx, dt) {
      if (getExpeditionView(ctx.run).seed === null) return;
      stepper ??= expeditionRuntime.get()?.createExpeditionStepper() ?? null;
      stepper?.step(ctx, dt);
    },
    // No `reset`: a respawn resets the sim, and what it cost has to stand.
  };
}

/** The player of `run` wiped out: an expedition charges for it. */
export function chargeWipeout(run: Run): void {
  if (getExpeditionView(run).seed !== null) expeditionRuntime.get()?.chargeExpeditionWipeout(run);
}
