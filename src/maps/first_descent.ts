/**
 * first_descent.ts — the taught reach (`first_descent.json`): seven short segments, one lesson each
 * on the first five (systems/lessons), then calm water to finish in.
 *
 * Not part of the campaign chain: no unlock behind it, no next map, off the campaign list. The
 * Start menu offers it on its own (ui/coach/FirstDescentMenu.tsx).
 */

import type { SegmentRange } from '../systems/map/MapSystem';

export const FIRST_DESCENT_MAP_ID = 'first_descent';

/** The hour every First Descent is launched at: morning light, and the same water each time. */
export const FIRST_DESCENT_LAUNCH_HOUR = 9;

/** Calm water past the authored reach: a run ends on its last lesson, not on a segment. */
export const FIRST_DESCENT_FALLBACK_PROGRESSION: SegmentRange[] = [
  {
    indexFrom: 7,
    config: {
      biome: 'canyonSummer',
      type: 'normal',
      width: 35,
      waterWidth: 16,
      verticalBias: -0.2,
      meanderStrength: 0.1,
      flowSpeed: 0.8,
      rockDensity: 'low',
    },
  },
];
