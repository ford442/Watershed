import { useGameStore, type GameStore } from '../../systems/GameState';
import { useT } from '../../i18n/useT';
import { getLocale } from '../../i18n/i18n';

/*
 * Per-frame readouts (#465 C4). The store gets speed, distance and score every
 * frame; selecting the raw floats here reconciled the whole HUD at 60 Hz. Each
 * readout is a leaf that selects its *formatted* string, so only that text node
 * re-renders, and only when the visible text changes.
 */
export type HudTextSelector = (s: GameStore) => string;

/**
 * The readouts' number formats, rebuilt only when the locale changes: the
 * selectors run on every store write, so they reuse two formatters instead of
 * `toLocaleString()` (which builds one per call) or the keyed format.ts cache.
 */
let readoutLocale = '';
let intFormat: Intl.NumberFormat | null = null;
let km2Format: Intl.NumberFormat | null = null;
function readoutFormats(): { int: Intl.NumberFormat; km2: Intl.NumberFormat } {
  const locale = getLocale();
  if (locale !== readoutLocale || !intFormat || !km2Format) {
    readoutLocale = locale;
    intFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
    km2Format = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return { int: intFormat, km2: km2Format };
}

export const selectSpeedText: HudTextSelector = (s) => readoutFormats().int.format(Math.max(0, Math.round(s.currentSpeed)));
export const selectDistanceKmText: HudTextSelector = (s) => readoutFormats().km2.format(s.distance / 1000);
export const selectScoreText: HudTextSelector = (s) => readoutFormats().int.format(Math.floor(s.score));
export const selectHighScoreText: HudTextSelector = (s) => readoutFormats().int.format(Math.floor(s.highScore));
export const selectTopSpeedText: HudTextSelector = (s) => readoutFormats().int.format(Math.round(s.topSpeed));

export function HudText({ select }: { select: HudTextSelector }) {
  // Subscribed to the locale so a language change re-runs the selector's format.
  useT();
  return <>{useGameStore(select)}</>;
}
