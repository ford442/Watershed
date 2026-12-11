/**
 * photoSky.ts — Photo mode's time-of-day scrub (E.1), leaving the run's clock as it was.
 *
 * The sky clock is sim state (launch hour + elapsed sim time). Scrubbing re-seeds it at the
 * chosen hour; leaving puts the launch hour, the atmosphere and the elapsed time back, so the
 * run resumes on exactly the sun it paused on. Nothing here ticks the clock.
 */
import { getSkyClock, resetSkyClock, tickSkyClock } from '../sky/skyClock';
import type { MapAtmosphere } from '../../maps/atmosphere';

interface Saved {
  launchHour: number;
  elapsedSimSec: number;
  atmosphere: MapAtmosphere;
}

// run-state: session — the clock to put back when this page's photo mode closes
let saved: Saved | null = null;

/** The game hour on the clock now, wrapped to 0…24. */
export function currentPhotoHour(): number {
  const h = getSkyClock().hour % 24;
  return h < 0 ? h + 24 : h;
}

/** Show the sky at `hour` (0…24). The first call remembers the run's clock. */
export function scrubSky(hour: number): void {
  const clock = getSkyClock();
  saved ??= { launchHour: clock.launchHour, elapsedSimSec: clock.elapsedSimSec, atmosphere: clock.atmosphere };
  resetSkyClock(((hour % 24) + 24) % 24, saved.atmosphere);
}

/** Put the run's own clock back (no-op when nothing was scrubbed). */
export function restoreSky(): void {
  if (!saved) return;
  const { launchHour, elapsedSimSec, atmosphere } = saved;
  saved = null;
  resetSkyClock(launchHour, atmosphere);
  tickSkyClock(elapsedSimSec);
}
