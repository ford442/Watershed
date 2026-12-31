/** What a body does to the water it moves through, decided on the sim's clock (#682 B1). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runSimCore } from '../../sim/core/SimCore';
import { freshRun } from '../../sim/core/runScope';
import { gameEvents } from '../events/GameEvents';
import { consumeSWEDisturbances, setSWEActiveBudget } from './SWEHeightField';
import { SWE_BUDGETS } from './sweQuality';
import { createSplashSimSystem } from './splashSimSystem';

const pos = { x: 0, y: 2, z: -20 };
const vel = { x: 0, y: 0, z: 0 };
const body = { translation: () => pos, linvel: () => vel };
let contacts: string[] = [];

beforeEach(() => {
  freshRun();
  setSWEActiveBudget(SWE_BUDGETS.medium);
  Object.assign(pos, { x: 0, y: 2, z: -20 });
  Object.assign(vel, { x: 0, y: 0, z: 0 });
  contacts = [];
  gameEvents.on('water-contact', ({ kind }) => contacts.push(kind));
  runSimCore().register(createSplashSimSystem({ getBody: () => body }));
});
afterEach(() => consumeSWEDisturbances());

describe('the splash system', () => {
  it('disturbs the field where a body goes in and where it comes out, once each', () => {
    const sim = runSimCore();
    sim.step();
    expect(contacts).toEqual([]);
    pos.y = -1;
    sim.step();
    sim.step();
    expect(consumeSWEDisturbances()).toEqual([{ worldX: 0, worldZ: -20, radius: 2.2, amplitude: 0.55 }]);
    pos.y = 2;
    sim.step();
    expect(consumeSWEDisturbances()).toEqual([{ worldX: 0, worldZ: -20, radius: 1.4, amplitude: 0.28 }]);
    expect(contacts).toEqual(['entry', 'exit']);
  });

  it('draws two numbers from the run every step a body foams, whatever they decide, and none otherwise', () => {
    const sim = runSimCore();
    const draws = sim.ctx.rng;
    let drawn = 0;
    Object.assign(sim.ctx, {
      rng: () => {
        drawn += 1;
        return draws();
      },
    });
    pos.y = -1;
    vel.z = -9;
    sim.step(); // the entry
    expect(drawn).toBe(0);
    for (let i = 0; i < 40; i += 1) sim.step();
    expect(drawn).toBe(80);
    expect(contacts.filter((kind) => kind === 'foam').length).toBeGreaterThan(20);
    vel.z = 0;
    sim.step();
    expect(drawn).toBe(80);
  });
});
