import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SIM_DT, type SimContext } from '../../sim/core/SimCore';
import { createSweHostState } from './sweHost';
import { sweBudgetForQuality } from './sweQuality';
import { applyWaterForces } from './waterForceBridge';
import { createWaterSimSystem } from './waterSimSystem';

vi.mock('./waterForceBridge', () => ({ applyWaterForces: vi.fn(() => ({ owner: 'ts-mirror', vehicleFlow: {} })) }));

const body = {
  translation: () => ({ x: 0, y: 0, z: 0 }),
  linvel: () => ({ x: 0, y: 0, z: 0 }),
  applyImpulse: () => {},
};
const frames = () => vi.mocked(applyWaterForces).mock.calls.map(([frame]) => frame);

describe('the water system', () => {
  beforeEach(() => vi.mocked(applyWaterForces).mockClear());

  const create = () =>
    createWaterSimSystem({
      host: createSweHostState(),
      getBody: () => body,
      getVehicleType: () => 'runner',
      getBudget: () => sweBudgetForQuality('low'),
      getModule: () => null,
      getWorker: () => null,
    });

  it('keeps its clock through a respawn, which starts the sim clock over', () => {
    const water = create();
    for (const time of [SIM_DT, 2 * SIM_DT]) water.step({ time } as SimContext, SIM_DT);
    water.reset?.({} as SimContext);
    water.step({ time: SIM_DT } as SimContext, SIM_DT);
    expect(frames().map((f) => f.timeSeconds)).toEqual([1, 2, 3].map((n) => expect.closeTo(n * SIM_DT + 1e-6, 9)));
    for (const { dt } of frames().slice(1)) expect(dt).toBeCloseTo(SIM_DT, 9);
  });
});
