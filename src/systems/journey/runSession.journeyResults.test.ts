/**
 * runSession journey-results helpers for the delta finale.
 */

import { describe, expect, it, beforeEach } from 'vitest';
import {
  getJourneyResultsSummary,
  initRunSession,
  recordUprightDistance,
  stepRunSurvival,
} from './runSession';
import { gameplayProfileForBiome } from '../gameplay/gameplayProfile';
import { freshRun } from '../../sim/core/runScope';

describe('runSession journey results', () => {
  beforeEach(() => {
    freshRun();
  });

  it('tracks peak wetness and upright distance for results UI', () => {
    initRunSession({ mapId: 'delta', launchHour: 17 });

    stepRunSurvival({
      dt: 2,
      climate: gameplayProfileForBiome('delta'),
      inWater: true,
      windSpeed: 2,
    });
    recordUprightDistance(120.5);

    const summary = getJourneyResultsSummary();
    expect(summary).not.toBeNull();
    expect(summary!.mapId).toBe('delta');
    expect(summary!.launchHour).toBe(17);
    expect(summary!.peakWetness).toBeGreaterThan(0.5);
    expect(summary!.uprightDistanceMeters).toBeCloseTo(120.5, 1);
    expect(summary!.cachesRetrieved).toBe(0);
  });
});
