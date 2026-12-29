/** raceText.ts — the room's states as catalog keys (#671). */
import type { PlainKey, TFunction } from '../i18n/i18n';
import { formatSplit } from '../i18n/format';
import { mapLabel } from '../i18n/mapLabel';
import { isMapRegistryId } from '../maps/registry';
import type { UserRiver } from '../systems/map/userRiverSession';
import type { RaceTerms } from './raceContract';
import type { RaceProblem, RaceState } from './raceSession';

export const PROBLEM: Record<RaceProblem, PlainKey> = {
  damaged: 'race.problem.damaged',
  version: 'race.problem.version',
  'other-room': 'race.problem.other-room',
  build: 'race.problem.build',
  unsupported: 'race.problem.unsupported',
  unreachable: 'race.problem.unreachable',
  lost: 'race.problem.lost',
  gone: 'race.problem.gone',
  'not-started': 'race.problem.not-started',
};

export function refusalKey({ reason, by }: NonNullable<RaceState['refusal']>): PlainKey {
  if (reason === 'assists') {
    // The guest's page judges; the host's is told.
    return by === 'me' ? 'race.refused.assists.mine' : 'race.refused.assists.theirs';
  }
  return `race.refused.${reason}`;
}

export function riverName(t: TFunction, terms: RaceTerms, river: UserRiver | null): string {
  if (river) return river.label;
  const map = isMapRegistryId(terms.mapId) ? mapLabel(terms.mapId) : terms.mapId;
  return terms.conditions.dailyKey ? `${t('race.river.daily')} (${map})` : map;
}

/** A length of time between two boats, unsigned: "1.24 s" is the sentence's job. */
export const gapText = (gapMs: number): string => formatSplit(Math.abs(gapMs) / 1000, { signed: false });

/** Over the line together, to the step. */
export const isLevel = (gapMs: number): boolean => Math.abs(gapMs) < 1;

/** Who won, as a sentence; null until that can be said. */
export function resultLine(t: TFunction, { mine, theirs, line }: Pick<RaceState, 'mine' | 'theirs' | 'line'>): string | null {
  if (mine.finishMs === null) return null;
  if (theirs.finishMs === null) {
    return line === 'lost' || theirs.standing === 'left' || theirs.standing === 'void' ? t('race.result.alone') : t('race.result.waiting');
  }
  const gapMs = mine.finishMs - theirs.finishMs;
  if (isLevel(gapMs)) return t('race.result.level');
  return t(gapMs < 0 ? 'race.result.won' : 'race.result.lost', { gap: gapText(gapMs) });
}
