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
import { raftCautiousPolicy, raftNovicePolicy, raftPilot, raftPolicy, raftRacerPolicy } from './raft';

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

/**
 * A fresh pilot of `name` over `run`; `seed` varies the pilot's own noise. The name is a style,
 * the vehicle the run's: on a raft run `cautious` / `racer` / `novice` are the paddlers of
 * pilots/raft.ts and `centreline` the plain one (no hazard hold).
 */
export function createNamedPilot(name: PilotName, run: HeadlessRun, seed = 0): Pilot {
  if (run.vehicle === 'raft') {
    switch (name) {
      case 'cautious':
        return raftPilot(run, name, raftCautiousPolicy());
      case 'centreline':
        return raftPilot(run, name, raftPolicy({ margin: null }));
      case 'racer':
        return raftPilot(run, name, raftRacerPolicy());
      case 'novice':
        return raftPilot(run, name, raftNovicePolicy({ seed: seed + 1 }));
    }
  }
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
