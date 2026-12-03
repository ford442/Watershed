/**
 * registry.ts — the pilots a report or a sweep can name (#577 C/E).
 *
 * `--pilot racer,novice` on the campaign CLI and the baseline files' `pilot` field resolve here.
 * The `seed` is the run's seed index (`--seeds 3` → 0, 1, 2): it varies a pilot's own noise (the
 * novice) and nothing else; the map's procedural seed is the run's.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type { HeadlessRun } from '../createHeadlessRun';
import { cautiousPilot } from './cautious';
import { centrelinePilot } from './centreline';
import { novicePilot } from './novice';
import type { Pilot } from './pilot';
import { racerPilot } from './racer';

export const PILOT_NAMES = ['cautious', 'centreline', 'racer', 'novice'] as const;
export type PilotName = (typeof PILOT_NAMES)[number];

/** Pilots whose runs vary with the seed index (their own noise). The others are one run per cell: `--seeds` would repeat it. */
const SEEDED: ReadonlySet<PilotName> = new Set(['novice']);

export function isSeededPilot(name: PilotName): boolean {
  return SEEDED.has(name);
}

export function isPilotName(name: string): name is PilotName {
  return (PILOT_NAMES as readonly string[]).includes(name);
}

/** A fresh pilot of `name` over `run`; `seed` varies the pilot's own noise. */
export function createNamedPilot(name: PilotName, run: HeadlessRun, seed = 0): Pilot {
  switch (name) {
    case 'cautious':
      return cautiousPilot(run);
    case 'centreline':
      return centrelinePilot(run);
    case 'racer':
      return racerPilot(run);
    case 'novice':
      return novicePilot(run, { seed: seed + 1 });
  }
}
