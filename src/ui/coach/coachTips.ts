/**
 * coachTips.ts — the situations the coach speaks up in, in any run: what it
 * says, which control it names, and how often before it stays quiet. Pure: the
 * HUD reports what is happening, this says whether that is news.
 */
import type { ControlId } from './controlTable';

export const TIP_IDS = ['roll', 'swim', 'climb', 'portage', 'damRelease', 'cold'] as const;
export type TipId = (typeof TIP_IDS)[number];

/** Times a tip is shown on a device before the coach stays quiet about it. */
export const TIP_LIMIT = 3;
/** How long a tip stays up (ms). */
export const TIP_SHOW_MS = 5000;

export interface TipDef {
  readonly glyph: string;
  readonly controls: readonly ControlId[];
}

export const TIPS: Readonly<Record<TipId, TipDef>> = {
  roll: { glyph: '↻', controls: ['roll'] },
  swim: { glyph: '≈', controls: ['stroke'] },
  climb: { glyph: '⤴', controls: ['climb'] },
  portage: { glyph: '⇪', controls: ['portage'] },
  damRelease: { glyph: '⚠', controls: [] },
  cold: { glyph: '❄', controls: [] },
};

/** What the HUD polls for the tips that have no event of their own. */
export interface TipWatch {
  /** In the water with the hull within the climb's reach. */
  readonly canClimb: boolean;
  /** Core temperature 0–1 (1 warm), and the swimmer's cold 0–1. */
  readonly coreTemp: number;
  readonly swimCold: number;
}

/** Half the warmth gone, on either meter. */
const halfCold = (w: TipWatch): boolean => w.coreTemp <= 0.5 || w.swimCold >= 0.5;

/** The tips that have just become true between two polls. */
export function risingTips(prev: TipWatch, next: TipWatch): TipId[] {
  const out: TipId[] = [];
  if (next.canClimb && !prev.canClimb) out.push('climb');
  if (halfCold(next) && !halfCold(prev)) out.push('cold');
  return out;
}
