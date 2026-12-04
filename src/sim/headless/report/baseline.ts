/**
 * baseline.ts — a run report against its committed baseline (#577 D.2).
 *
 * `verification/campaign-baselines/<map>-<vehicle>-<pilot>.json` holds the spec a baseline was
 * run with (its vehicle included: a spec without one is the map's own, the raft on the delta) and
 * the numbers it read. A report is compared field by field:
 *
 *   - `finished` must not flip from true to false: a pilot that could finish a map and no longer
 *     can is a balance regression whatever else moved (the "cautious must finish" rule);
 *   - `timeSec` may move by `tolerance.timePct` (5 %) either way;
 *   - deaths, respawns, the furthest segment, the stop reason and the hazard counts are exact:
 *     a run is deterministic, so any change is a change in the game, not noise.
 *
 * Every mismatch is one readable line (`meander/cautious: timeSec 341.2 → 366.0 (+7.3 %, tolerance 5 %)`),
 * which is what the CI job prints and posts. Updating a baseline is a deliberate act in the PR:
 * `pnpm campaign --baselines --write`.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type { RunReport, RunSpec } from './runReport';
import { resolveRunSpec, RUN_REPORT_SCHEMA } from './runReport';
import { defaultHeadlessVehicle } from '../vehicle';

export interface BaselineExpect {
  finished: boolean;
  stop: RunReport['stop'];
  timeSec: number | null;
  finishSegment: number | null;
  furthestSegment: number;
  deaths: number;
  deathsBySegment: Record<string, number>;
  respawns: number;
  hazards: { telegraphed: number; activated: number; hits: number; survived: number };
}

export interface Baseline {
  schema: number;
  spec: RunSpec;
  expect: BaselineExpect;
  tolerance: { timePct: number };
}

export const DEFAULT_TIME_TOLERANCE_PCT = 5;

/** The file name a spec's baseline lives under (`<map>-<vehicle>-<pilot>.json`). */
export function baselineName(spec: Pick<RunSpec, 'map' | 'pilot' | 'vehicle'>): string {
  return `${spec.map}-${spec.vehicle ?? defaultHeadlessVehicle(spec.map)}-${spec.pilot}.json`;
}

/** How a baseline names its run in a diff line: `meander/cautious`, or `delta/raft/cautious` off the runner. */
function baselineLabel(spec: Pick<RunSpec, 'map' | 'pilot' | 'vehicle'>): string {
  const vehicle = spec.vehicle ?? defaultHeadlessVehicle(spec.map);
  return vehicle === 'runner' ? `${spec.map}/${spec.pilot}` : `${spec.map}/${vehicle}/${spec.pilot}`;
}

/** The part of a report a baseline pins. */
export function expectOf(report: RunReport): BaselineExpect {
  const { telegraphed, activated, hits, survived } = report.hazards;
  return {
    finished: report.finished,
    stop: report.stop,
    timeSec: report.timeSec,
    finishSegment: report.finishSegment,
    furthestSegment: report.furthestSegment,
    deaths: report.deaths.length,
    deathsBySegment: report.deathsBySegment,
    respawns: report.respawns,
    hazards: { telegraphed, activated, hits, survived },
  };
}

/** A baseline for `report`, run from `spec`. */
export function baselineOf(spec: RunSpec, report: RunReport, timePct = DEFAULT_TIME_TOLERANCE_PCT): Baseline {
  return { schema: RUN_REPORT_SCHEMA, spec: resolveRunSpec(spec), expect: expectOf(report), tolerance: { timePct } };
}

const fmt = (value: unknown): string => (typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value));

/** Every way `report` differs from `baseline`, one line each; empty when it matches. */
export function compareToBaseline(baseline: Baseline, report: RunReport): string[] {
  const label = baselineLabel(baseline.spec);
  const out: string[] = [];
  if (baseline.schema !== RUN_REPORT_SCHEMA) {
    out.push(`${label}: baseline schema ${baseline.schema}, reports are ${RUN_REPORT_SCHEMA} — re-record it`);
    return out;
  }
  const want = baseline.expect;
  const got = expectOf(report);

  if (want.finished && !got.finished) {
    const why = report.deaths.at(-1);
    out.push(
      `${label}: no longer finishes (${got.stop}${why ? `, last death in segment ${why.segmentIndex}, ${why.cause}` : ''}; furthest segment ${got.furthestSegment}, was ${want.furthestSegment})`,
    );
  } else if (!want.finished && got.finished) {
    out.push(`${label}: now finishes (${got.timeSec} s) — it did not in the baseline`);
  }

  if (want.timeSec !== null && got.timeSec !== null) {
    const pct = ((got.timeSec - want.timeSec) / want.timeSec) * 100;
    if (Math.abs(pct) > baseline.tolerance.timePct) {
      const sign = pct > 0 ? '+' : '';
      out.push(`${label}: timeSec ${want.timeSec} → ${got.timeSec} (${sign}${pct.toFixed(1)} %, tolerance ${baseline.tolerance.timePct} %)`);
    }
  }

  const exact: Array<keyof BaselineExpect> = ['stop', 'finishSegment', 'furthestSegment', 'deaths', 'deathsBySegment', 'respawns', 'hazards'];
  for (const key of exact) {
    if (key === 'stop' && want.finished !== got.finished) continue; // said above
    const a = fmt(want[key]);
    const b = fmt(got[key]);
    if (a !== b) out.push(`${label}: ${key} ${a} → ${b}`);
  }
  return out;
}
