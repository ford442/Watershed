import { describe, expect, it } from 'vitest';
import { decideServiceWorker, type SwEnvironment } from './swPolicy';

const player: SwEnvironment = { prod: true, hasServiceWorker: true, webdriver: false, swParam: null };

describe('decideServiceWorker (#597 E.2)', () => {
  it("registers on a player's production page", () => {
    expect(decideServiceWorker(player)).toBe('register');
  });

  it('never registers in dev, nor where the browser has no service workers', () => {
    expect(decideServiceWorker({ ...player, prod: false })).toBe('skip');
    expect(decideServiceWorker({ ...player, prod: false, swParam: '1' })).toBe('skip');
    expect(decideServiceWorker({ ...player, hasServiceWorker: false })).toBe('skip');
    expect(decideServiceWorker({ ...player, hasServiceWorker: false, swParam: '0' })).toBe('skip');
  });

  it('keeps automation off it unless the page opts in with ?sw=1', () => {
    expect(decideServiceWorker({ ...player, webdriver: true })).toBe('skip');
    expect(decideServiceWorker({ ...player, webdriver: true, swParam: '1' })).toBe('register');
  });

  it('?sw=0 unregisters, in dev too', () => {
    expect(decideServiceWorker({ ...player, swParam: '0' })).toBe('unregister');
    expect(decideServiceWorker({ ...player, prod: false, swParam: '0' })).toBe('unregister');
  });
});
