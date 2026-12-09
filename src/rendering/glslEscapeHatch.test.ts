import { readGlslEscapeHatch, recordGlslBoot, resetGlslEscapeHatchSession } from './glslEscapeHatch';
import { STORE_KEYS, resetStoreForTests, storeSet } from '../systems/persistence/store';

beforeEach(() => {
  resetStoreForTests();
  localStorage.clear();
  resetGlslEscapeHatchSession();
});

describe('GLSL escape-hatch counter (#609)', () => {
  it('starts empty', () => {
    expect(readGlslEscapeHatch()).toEqual({ total: 0, byReason: {}, lastAt: null, lastReason: null });
  });

  it('counts a session once, by reason, across page loads', () => {
    recordGlslBoot('query-glsl');
    recordGlslBoot('query-glsl'); // a remount of the same session
    expect(readGlslEscapeHatch().total).toBe(1);

    resetGlslEscapeHatchSession(); // next page load
    const tally = recordGlslBoot('renderer-fallback');
    expect(tally.total).toBe(2);
    expect(tally.byReason).toEqual({ 'query-glsl': 1, 'renderer-fallback': 1 });
    expect(tally.lastReason).toBe('renderer-fallback');
    expect(typeof tally.lastAt).toBe('number');
    expect(readGlslEscapeHatch()).toEqual(tally);
  });

  it('survives a corrupt or foreign stored value', () => {
    storeSet(STORE_KEYS.glslEscapeHatch, '{not json');
    expect(readGlslEscapeHatch().total).toBe(0);
    storeSet(STORE_KEYS.glslEscapeHatch, JSON.stringify({ total: -3, byReason: { bogus: 4, 'stored-glsl': 2 }, lastReason: 'x' }));
    expect(readGlslEscapeHatch()).toEqual({ total: 0, byReason: { 'stored-glsl': 2 }, lastAt: null, lastReason: null });
  });
});
