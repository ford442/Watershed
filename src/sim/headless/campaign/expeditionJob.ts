/**
 * expeditionJob.ts — `pnpm campaign --expedition`: is every river the generator draws one that can
 * be run? (#684 A)
 *
 * Every reach of every seed (both channels of each fork) goes through the level validators, on the
 * CLI's own thread. Then the novice runs them, one reach per run, through the mode a player plays:
 * the expedition started at that depth, finished when the vehicle crosses the next fork with
 * warmth and time left. One channel per seed and depth, and the vehicles in turn, so a sweep of N
 * seeds is N runs per depth and holds both channels, every vehicle and N novices.
 *
 * `--whole` runs whole expeditions instead, from the launch until the reserves are gone: how deep a
 * pilot gets, which is what the reserves' table is tuned on.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import { validateLevel } from '../../../utils/levelValidator';
import { expeditionLaunch, type Channel } from '../../../systems/expedition/channelPlan';
import { FIRST_DEPTH } from '../../../systems/expedition/expeditionTables';
import { generateReach } from '../../../systems/expedition/generateReach';
import type { VehicleKind } from '../../../vehicles/vehicleKind';
import type { PilotName } from '../pilots/registry';
import type { RunReport, RunSpec } from '../report/runReport';

/** The share of runs the novice must finish, by depth: the deepest row at or under a depth holds. */
export const FINISH_FLOORS: ReadonlyArray<{ from: number; share: number }> = [
  { from: 1, share: 0.95 },
  { from: 4, share: 0.9 },
  { from: 7, share: 0.8 },
];

export const finishFloor = (depth: number): number => FINISH_FLOORS.reduce((share, row) => (depth >= row.from ? row.share : share), 1);

export interface ExpeditionSweep {
  /** This many seeds, from `fromSeed` on. */
  seeds: number;
  fromSeed: number;
  depths: readonly [from: number, to: number];
  vehicles: readonly VehicleKind[];
  pilot: PilotName;
  whole: boolean;
}

/** The whole expedition's cap: 90 minutes, more than its clock gives any pilot at the paces of the table. */
const WHOLE_FRAMES = 60 * 60 * 90;

/** The runs of a sweep. */
export function expeditionSpecs({ seeds, fromSeed, depths, vehicles, pilot, whole }: ExpeditionSweep): RunSpec[] {
  const specs: RunSpec[] = [];
  const base = (seed: number, vehicle: VehicleKind): RunSpec => ({
    map: 'expedition',
    pilot,
    vehicle,
    seedIndex: seed,
    proceduralSeed: seed,
    ...expeditionLaunch(seed),
    // The reserves are what stop a run here, not a count of deaths, nor the time since the last new
    // segment: a wipeout goes back to still water, and a raft is minutes on the way down again.
    maxDeaths: 100,
    stallSec: 3600,
  });
  for (let seed = fromSeed; seed < fromSeed + seeds; seed += 1) {
    if (whole) {
      for (const vehicle of vehicles) specs.push({ ...base(seed, vehicle), maxFrames: WHOLE_FRAMES });
      continue;
    }
    for (let depth = depths[0]; depth <= depths[1]; depth += 1) {
      const channel: Channel = depth === FIRST_DEPTH ? 0 : (((seed >> 1) + depth) & 1) as Channel;
      const vehicle = vehicles[(seed + depth) % vehicles.length]!;
      specs.push({ ...base(seed, vehicle), expedition: { depth, channel, reaches: 1 } });
    }
  }
  return specs;
}

/** Every reach of the sweep's seeds, both channels, against the level validators: what is wrong, one line each. */
export function invalidReaches({ seeds, fromSeed, depths }: Pick<ExpeditionSweep, 'seeds' | 'fromSeed' | 'depths'>): { reaches: number; problems: string[] } {
  const problems: string[] = [];
  let reaches = 0;
  for (let seed = fromSeed; seed < fromSeed + seeds; seed += 1) {
    for (let depth = depths[0]; depth <= depths[1]; depth += 1) {
      for (const channel of depth === FIRST_DEPTH ? ([0] as const) : ([0, 1] as const)) {
        reaches += 1;
        const result = validateLevel(generateReach(seed, depth, channel));
        for (const { field, error } of [...result.errors, ...result.warnings]) problems.push(`seed ${seed} depth ${depth} channel ${channel}: ${field} ${error}`);
      }
    }
  }
  return { reaches, problems };
}

const depthOf = (r: RunReport): number => r.expedition!.reaches[0]!.depth;
const mean = (xs: readonly number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const percent = (n: number, of: number): string => (of === 0 ? '—' : `${Math.round((100 * n) / of)} %`);
const mmss = (sec: number): string => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;

export interface DepthRow {
  depth: number;
  runs: number;
  finished: number;
  floor: number;
}

/** Each depth's finish rate against its floor. */
export function depthRows(reports: readonly RunReport[]): DepthRow[] {
  const depths = [...new Set(reports.map(depthOf))].sort((a, b) => a - b);
  return depths.map((depth) => {
    const runs = reports.filter((r) => depthOf(r) === depth);
    return { depth, runs: runs.length, finished: runs.filter((r) => r.finished).length, floor: finishFloor(depth) };
  });
}

const table = (head: readonly string[], rows: ReadonlyArray<readonly string[]>): string => {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]!.length)));
  const line = (cells: readonly string[]) => `| ${cells.map((c, i) => c.padEnd(widths[i]!)).join(' | ')} |`;
  return [line(head), `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`, ...rows.map(line)].join('\n');
};

/** The reaches a sweep's runs did not finish, one line each: what to run again. */
export function unfinishedReaches(reports: readonly RunReport[]): string[] {
  return reports
    .filter((r) => !r.finished)
    .map((r) => {
      const [reach] = r.expedition!.reaches;
      const deaths = Object.entries(r.deathsBySegment).map(([segment, n]) => `${segment}×${n}`).join(' ');
      return `seed ${r.seedIndex} depth ${reach!.depth} channel ${reach!.channel} (${reach!.character}, ${reach!.biome}, ${reach!.forecast}) ${r.vehicle}: ${r.expedition!.over ?? r.stop} at segment ${r.furthestSegment}, warmth ${r.expedition!.low.warmth}, ${r.expedition!.time} s left, deaths ${deaths || '—'}`;
    });
}

/** The sweep's table: BALANCE.md's, and the CI step summary's. */
export function expeditionTable(reports: readonly RunReport[], vehicles: readonly VehicleKind[]): string {
  const head = ['depth', 'finished', 'floor', ...vehicles, 'time', 'wipeouts', 'warmth left', 'time left'];
  const body = depthRows(reports).map(({ depth, runs, finished, floor }) => {
    const all = reports.filter((r) => depthOf(r) === depth);
    const done = all.filter((r) => r.finished);
    return [
      String(depth),
      `${finished}/${runs} (${percent(finished, runs)})`,
      `${Math.round(floor * 100)} %`,
      ...vehicles.map((v) => {
        const of = all.filter((r) => r.vehicle === v);
        return `${of.filter((r) => r.finished).length}/${of.length}`;
      }),
      mmss(mean(done.map((r) => r.timeSec!))),
      mean(all.map((r) => r.expedition!.over || r.deaths.length ? r.deaths.length : 0)).toFixed(2),
      mean(done.map((r) => r.expedition!.low.warmth)).toFixed(2),
      `${Math.round(mean(done.map((r) => r.expedition!.low.time)))} s`,
    ];
  });
  return table(head, body);
}

/** How deep whole expeditions got, by vehicle. */
export function wholeTable(reports: readonly RunReport[], vehicles: readonly VehicleKind[]): string {
  const rows = vehicles.map((v) => {
    const runs = reports.filter((r) => r.vehicle === v);
    const depths = runs.map((r) => r.expedition!.depth).sort((a, b) => a - b);
    const ended = (over: 'warmth' | 'time' | null) => String(runs.filter((r) => r.expedition!.over === over).length);
    return [
      v,
      String(runs.length),
      `${depths[0] ?? '—'} / ${depths[depths.length >> 1] ?? '—'} / ${depths[depths.length - 1] ?? '—'}`,
      mmss(mean(runs.map((r) => r.steps / 60))),
      mean(runs.map((r) => r.deaths.length)).toFixed(1),
      ended('warmth'),
      ended('time'),
      ended(null),
    ];
  });
  return table(['vehicle', 'runs', 'depth min / median / max', 'length', 'wipeouts', 'cold', 'out of time', 'cut'], rows);
}

/** What a sweep's result breaks: a floor missed. Empty when it holds. */
export function brokenFloors(reports: readonly RunReport[]): string[] {
  return depthRows(reports)
    .filter(({ finished, runs, floor }) => finished < Math.floor(floor * runs))
    .map(({ depth, finished, runs, floor }) => `depth ${depth}: the novice finished ${finished} of ${runs}, under the floor of ${Math.round(floor * 100)} %`);
}

