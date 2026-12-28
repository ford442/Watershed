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
 *     a run is deterministic, so any change is a change in the game, not noise;
 *   - on a boat run, the capsizes, climbs back aboard and portages are exact too (#624 C:
 *     `vehicleModes`; a runner baseline has none).
 *
 * Every mismatch is one readable line (`meander/cautious h18: timeSec 341.2 → 366.0 (+7.3 %, tolerance 5 %)`),
 * which is what the CI job prints and posts. Updating a baseline is a deliberate act in the PR:
 * `pnpm campaign --baselines --write`.
 *
 * The set as a whole answers to `balanceRules` (#617 D.3, C.2): every cautious baseline finishes
 * unless `CAUTIOUS_UNFINISHED_ALLOW` names it with a reason (a list that only shrinks), the racer
 * is 10 % faster than the cautious pilot and the novice dies at least as often, per map, vehicle
 * and hour.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type { RunReport, RunSpec } from './runReport';
import { REPORT_DEFAULTS, resolveRunSpec, RUN_REPORT_SCHEMA } from './runReport';
import { defaultHeadlessVehicle } from '../vehicle';
import { VEHICLES } from '../../../vehicles/registry';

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
  /** Boat runs only (#624 C): capsizes, climbs back aboard, portages taken. */
  vehicleModes?: { capsizes: number; uncued: number; reboards: number; portages: number };
}

export interface Baseline {
  schema: number;
  spec: RunSpec;
  expect: BaselineExpect;
  tolerance: { timePct: number };
}

export const DEFAULT_TIME_TOLERANCE_PCT = 5;

/** The launch hours every map × vehicle × pilot is baselined at (#617 D.1): dawn, the afternoon melt pulse, evening. */
export const BASELINE_HOURS: readonly number[] = [6, 14, 18];

type BaselineKey = Pick<RunSpec, 'map' | 'pilot' | 'vehicle' | 'launchHour'>;

const hourTag = (spec: BaselineKey): string => `h${String(spec.launchHour ?? REPORT_DEFAULTS.launchHour).padStart(2, '0')}`;

/** The file name a spec's baseline lives under (`<map>-<vehicle>-<pilot>-h<hour>.json`). */
export function baselineName(spec: BaselineKey): string {
  return `${spec.map}-${spec.vehicle ?? defaultHeadlessVehicle(spec.map)}-${spec.pilot}-${hourTag(spec)}.json`;
}

/** How a baseline names its run in a diff line: `meander/cautious h18`, or `delta/raft/cautious h06` off the runner. */
function baselineLabel(spec: BaselineKey): string {
  const vehicle = spec.vehicle ?? defaultHeadlessVehicle(spec.map);
  return `${vehicle === 'runner' ? `${spec.map}/${spec.pilot}` : `${spec.map}/${vehicle}/${spec.pilot}`} ${hourTag(spec)}`;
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
    ...(VEHICLES[report.vehicle].swims
      ? {
          vehicleModes: {
            capsizes: report.vehicleModes.capsizes,
            uncued: report.vehicleModes.uncued,
            reboards: report.vehicleModes.reboards,
            portages: report.vehicleModes.portages,
          },
        }
      : {}),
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

  const exact: Array<keyof BaselineExpect> = [
    'stop',
    'finishSegment',
    'furthestSegment',
    'deaths',
    'deathsBySegment',
    'respawns',
    'hazards',
    'vehicleModes',
  ];
  for (const key of exact) {
    if (key === 'stop' && want.finished !== got.finished) continue; // said above
    const a = fmt(want[key]);
    const b = fmt(got[key]);
    if (a !== b) out.push(`${label}: ${key} ${a} → ${b}`);
  }
  return out;
}

/**
 * Cautious baselines allowed not to finish, each with the reason (#617 D.3). The list only
 * shrinks: `CAUTIOUS_UNFINISHED_CEILING` is its length when it was last cut, and the gate fails
 * past it; an entry whose baseline finishes again fails too, so it is taken out in the PR that
 * made it finish. Lower the ceiling with the list; never raise it.
 */
export const CAUTIOUS_UNFINISHED_ALLOW: ReadonlyArray<{ baseline: string; reason: string }> = [];
export const CAUTIOUS_UNFINISHED_CEILING = 0;

/** The racer finishes in at most this fraction of the cautious pilot's time (#617 C.2: 10 % faster). */
export const RACER_TIME_RATIO_MAX = 0.9;

/**
 * Every way a set of baselines breaks the balance rules, one line each; empty when it keeps them.
 *
 *   - a cautious baseline finishes, unless `allow` names it (with a reason);
 *   - `allow` holds at most `ceiling` entries, each naming a cautious baseline that does not finish;
 *   - per map, vehicle and hour: the racer's time is at most `RACER_TIME_RATIO_MAX` × the cautious
 *     pilot's, and the novice dies at least as often as the cautious pilot;
 *   - a boat never capsizes on a roll without its cue first (#624: `vehicleModes.uncued` is 0).
 */
export function balanceRules(
  baselines: readonly Baseline[],
  allow: ReadonlyArray<{ baseline: string; reason: string }> = CAUTIOUS_UNFINISHED_ALLOW,
  ceiling = CAUTIOUS_UNFINISHED_CEILING,
): string[] {
  const out: string[] = [];
  const allowed = new Map(allow.map((a) => [a.baseline, a.reason]));
  if (allow.length > ceiling) {
    out.push(`the unfinished allow-list has ${allow.length} entries, its ceiling is ${ceiling}: it only shrinks`);
  }
  const byName = new Map(baselines.map((b) => [baselineName(b.spec), b]));
  for (const a of allow) {
    const b = byName.get(a.baseline);
    if (!a.reason.trim()) out.push(`${a.baseline}: allowed not to finish without a reason`);
    if (!b) out.push(`${a.baseline}: allowed not to finish, but there is no such baseline — take it off the list`);
    else if (b.spec.pilot !== 'cautious') out.push(`${a.baseline}: the allow-list is for cautious baselines`);
    else if (b.expect.finished) out.push(`${a.baseline}: finishes now — take it off the allow-list and lower the ceiling`);
  }
  const cells = new Map<string, Map<string, Baseline>>();
  for (const b of baselines) {
    if (b.spec.pilot === 'cautious' && !b.expect.finished && !allowed.has(baselineName(b.spec))) {
      out.push(`${baselineLabel(b.spec)}: the cautious pilot does not finish (${b.expect.stop} at segment ${b.expect.furthestSegment})`);
    }
    const uncued = b.expect.vehicleModes?.uncued ?? 0;
    if (uncued > 0) out.push(`${baselineLabel(b.spec)}: ${uncued} capsize(s) with no cue first`);
    const cell = `${b.spec.map}/${b.spec.vehicle ?? defaultHeadlessVehicle(b.spec.map)}/${hourTag(b.spec)}`;
    if (!cells.has(cell)) cells.set(cell, new Map());
    cells.get(cell)!.set(b.spec.pilot, b);
  }
  for (const pilots of cells.values()) {
    const cautious = pilots.get('cautious');
    if (!cautious) continue;
    const racer = pilots.get('racer');
    const novice = pilots.get('novice');
    const c = cautious.expect.timeSec;
    if (racer && c !== null) {
      const r = racer.expect.timeSec;
      if (r === null) out.push(`${baselineLabel(racer.spec)}: the racer does not finish where the cautious pilot does`);
      else if (r > c * RACER_TIME_RATIO_MAX) {
        out.push(`${baselineLabel(racer.spec)}: ${r} s is ${((1 - r / c) * 100).toFixed(1)} % faster than cautious (${c} s); the rule is ${Math.round((1 - RACER_TIME_RATIO_MAX) * 100)} %`);
      }
    }
    if (novice && novice.expect.deaths < cautious.expect.deaths) {
      out.push(`${baselineLabel(novice.spec)}: the novice dies ${novice.expect.deaths}×, fewer than the cautious pilot (${cautious.expect.deaths}×)`);
    }
  }
  return out;
}
