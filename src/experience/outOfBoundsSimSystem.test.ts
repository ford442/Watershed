import { describe, expect, it, vi } from 'vitest';
import { SimCore } from '../sim/core/SimCore';
import { createPlainSimGame } from '../sim/core/simGame';
import { createOutOfBoundsSimSystem } from './outOfBoundsSimSystem';
import { POSITION_SANE } from '../vehicles/RunnerVehicle/hooks/runnerAirControl';

const still = { x: 0, y: 0, z: 0 };

function setup(y: number, enabled = true) {
  const pos = { x: 0, y, z: 0 };
  const core = new SimCore();
  const game = createPlainSimGame();
  core.ctx.game = game;
  core.register(
    createOutOfBoundsSimSystem({ isStageEnabled: () => enabled, setStageFailure: vi.fn() }, () => ({ translation: () => pos, linvel: () => still })),
  );
  return { core, pos, view: game.view };
}

describe('the out-of-bounds system', () => {
  it('wipes out a body that fell below the envelope, on the step it does', () => {
    const { core, pos, view } = setup(POSITION_SANE.yMin + 1);
    core.step();
    expect(view.isWipeout).toBe(false);
    pos.y = POSITION_SANE.yMin - 1;
    core.step();
    expect(view.isWipeout).toBe(true);
  });

  it('leaves a body that is not a number, and a stage switched off, alone', () => {
    const nan = setup(Number.NaN);
    nan.core.step();
    expect(nan.view.isWipeout).toBe(false);
    const off = setup(POSITION_SANE.yMin - 1, false);
    off.core.step();
    expect(off.view.isWipeout).toBe(false);
  });
});
