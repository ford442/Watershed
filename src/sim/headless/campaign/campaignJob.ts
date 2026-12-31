/**
 * campaignJob.ts — what one campaign worker runs (#577 E.1).
 *
 * `pnpm campaign` (scripts/campaign.mjs) fans a matrix of `RunSpec`s out over `worker_threads`.
 * Each worker loads this module once (through vite-node, the way vitest loads the campaign
 * tests) and calls `run(spec)` per job. A worker holds one WASM module for all its runs; each run
 * is its own `RunContext` (#593), so a worker never carries one run's state into the next.
 * `--set` overrides are process-wide (report/tunables.ts), which is why jobs run one at a time
 * inside a worker.
 *
 * The summary helpers live here too, so the CLI's main thread and the tests share one table.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import '../../../maps/levelsSync';
import { authoredMapIds, mapRegistryIds, MAP_REGISTRY, type MapRegistryId } from '../../../maps/registry';
import { VEHICLES } from '../../../vehicles/registry';
import { VEHICLE_KINDS, type VehicleKind } from '../../../vehicles/vehicleKind';
import { parseRiverText } from '../../../systems/map/userRiverImport';
import type { WatershedNativeModule } from '../../../systems/water/wasmAbi';
import { loadHeadlessNative } from '../nativeNode';
import { isPilotName, isSeededPilot, PILOT_NAMES } from '../pilots/registry';
import { balanceRules, BASELINE_HOURS, baselineName, baselineOf, compareToBaseline, type Baseline } from '../report/baseline';
import { runReport, type RunReport, type RunSpec } from '../report/runReport';
import { applyTunables, readTunable } from '../report/tunables';
import { campaignVehicles, defaultHeadlessVehicle } from '../vehicle';
import { ROUTES, recordRoute, type RouteName } from '../verify/recordRoute';
import { recordExpeditionScript, type ExpeditionScript } from './expeditionScript';
import { verifyRunText, type RunVerification } from '../verify/verifyRun';
import { simFingerprint } from '../../../experience/simTunables';

// run-state: session — the worker's one WASM module, shared by its runs (each run has its own context)
let native: WatershedNativeModule | null = null;

/** Run one spec in this worker. */
export async function runJob(spec: RunSpec): Promise<RunReport> {
  native ??= await loadHeadlessNative();
  return runReport(spec, native);
}

/** The gameplay tables' fingerprint, for `--sim-fingerprint` (experience/simFingerprint.generated.ts). */
export { simFingerprint };

/**
 * `pnpm campaign --verify`: re-simulate one `.wsrun` (verify/verifyRun.ts) in this process.
 * `river`: the text of the player's river it was on (`--river`); a record holds only its hash.
 */
export async function verifyJob(text: string, river: string | null = null): Promise<RunVerification> {
  native ??= await loadHeadlessNative();
  return verifyRunText(text, { native, ...(river !== null && { river: parseRiverText(river) }) });
}

/** The routes with a committed record, and the names of its files. */
export const recordedRoutes = (): Array<{ name: RouteName; script: string; record: string }> =>
  (Object.keys(ROUTES) as RouteName[]).map((name) => ({ name, script: ROUTES[name].script, record: ROUTES[name].record }));

/** `pnpm campaign --record-route`: one route's `.wsrun` (verify/recordRoute.ts). */
export async function recordRouteJob(name: RouteName, script: unknown): Promise<string> {
  native ??= await loadHeadlessNative();
  return (await recordRoute(name, script, native)).text;
}

/** `pnpm campaign --expedition --script`: a long run for the page to play (expeditionScript.ts). */
export async function expeditionScriptJob(seed: number, seconds: number): Promise<ExpeditionScript> {
  native ??= await loadHeadlessNative();
  return recordExpeditionScript(seed, seconds, native);
}

/** Throws on a `--set` key that names no numeric tunable (checked before any worker starts). */
export function checkOverrides(overrides: Record<string, number>): Record<string, { from: number; to: number }> {
  const out: Record<string, { from: number; to: number }> = {};
  for (const [key, to] of Object.entries(overrides)) out[key] = { from: readTunable(key), to };
  applyTunables(overrides)();
  return out;
}

/** The maps the lab runs by default and baselines: the listed ones (a taught reach is not a balance target). */
export const campaignMaps = (): MapRegistryId[] => mapRegistryIds().filter((id) => !MAP_REGISTRY[id].menuHidden);
/** Every map `--map` may name (an expedition is `--expedition`'s). */
export const knownMaps = authoredMapIds;
export const campaignPilots = (): string[] => [...PILOT_NAMES];
export const vehicleKinds = (): string[] => [...VEHICLE_KINDS];
export { isPilotName, isSeededPilot, balanceRules, BASELINE_HOURS, baselineName, baselineOf, compareToBaseline, campaignVehicles, defaultHeadlessVehicle };
export type { Baseline, RunReport, RunSpec, RunVerification };

export * from './expeditionJob';

/** One row of the summary: a (map, vehicle, pilot, hour) cell over its seeds. */
export interface SummaryRow {
  map: string;
  vehicle: VehicleKind;
  pilot: string;
  hour: number;
  runs: number;
  finished: number;
  /** Median finish time over the finished runs, s. */
  medianTimeSec: number | null;
  bestTimeSec: number | null;
  deaths: number;
  /** Boat capsizes and portages taken over the cell's runs (#624 C); 0 on the runner. */
  capsizes: number;
  portages: number;
  /** "segment×count" for the deadliest segments, most first. */
  deadliest: string;
  simPerWall: number;
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Group reports by (map, vehicle, pilot, hour) — seeds fold together. */
export function summarize(reports: RunReport[]): SummaryRow[] {
  const groups = new Map<string, RunReport[]>();
  for (const r of reports) {
    const key = `${r.map}\u0000${r.vehicle}\u0000${r.pilot}\u0000${r.launchHour}`;
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }
  const rows: SummaryRow[] = [];
  for (const list of groups.values()) {
    const first = list[0];
    const times = list.filter((r) => r.finished && r.timeSec !== null).map((r) => r.timeSec as number);
    const bySegment = new Map<string, number>();
    for (const r of list) for (const [seg, n] of Object.entries(r.deathsBySegment)) bySegment.set(seg, (bySegment.get(seg) ?? 0) + n);
    const deadliest = [...bySegment.entries()]
      .sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]))
      .slice(0, 3)
      .map(([seg, n]) => `${seg}×${n}`)
      .join(' ');
    const wall = list.reduce((n, r) => n + r.wallMs, 0);
    const sim = list.reduce((n, r) => n + r.steps / 60, 0);
    rows.push({
      map: first.map,
      vehicle: first.vehicle,
      pilot: first.pilot,
      hour: first.launchHour,
      runs: list.length,
      finished: times.length,
      medianTimeSec: median(times),
      bestTimeSec: times.length ? Math.min(...times) : null,
      deaths: list.reduce((n, r) => n + r.deaths.length, 0),
      capsizes: list.reduce((n, r) => n + (r.vehicleModes?.capsizes ?? 0), 0),
      portages: list.reduce((n, r) => n + (r.vehicleModes?.portages ?? 0), 0),
      deadliest,
      simPerWall: wall > 0 ? Math.round((sim / (wall / 1000)) * 10) / 10 : 0,
    });
  }
  const mapOrder = mapRegistryIds() as string[];
  rows.sort(
    (a, b) =>
      mapOrder.indexOf(a.map) - mapOrder.indexOf(b.map) ||
      b.vehicle.localeCompare(a.vehicle) ||
      a.pilot.localeCompare(b.pilot) ||
      a.hour - b.hour,
  );
  return rows;
}

const clock = (sec: number | null): string => {
  if (sec === null) return '—';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
};

/** The summary as a Markdown table (what the terminal prints and the CI posts). */
export function summaryTable(rows: SummaryRow[]): string {
  const head = ['map', 'vehicle', 'pilot', 'hour', 'finish', 'median', 'best', 'deaths', 'capsizes', 'portages', 'deadliest segments', 'sim×'];
  const body = rows.map((r) => [
    r.map,
    r.vehicle,
    r.pilot,
    String(r.hour).padStart(2, '0'),
    `${r.finished}/${r.runs}`,
    clock(r.medianTimeSec),
    clock(r.bestTimeSec),
    String(r.deaths),
    VEHICLES[r.vehicle].swims ? String(r.capsizes) : '—',
    VEHICLES[r.vehicle].swims ? String(r.portages) : '—',
    r.deadliest || '—',
    `${r.simPerWall}`,
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const line = (cells: string[]) => `| ${cells.map((c, i) => c.padEnd(widths[i])).join(' | ')} |`;
  return [line(head), `|${widths.map((w) => '-'.repeat(w + 2)).join('|')}|`, ...body.map(line)].join('\n');
}

const ms = (t: number | null): string => (t === null ? '—' : clock(t / 1000));

/** What `pnpm campaign --verify` prints: the record, what it claims, what re-running it found. */
export function verificationReport(v: RunVerification): string {
  const lines: string[] = [];
  const f = v.file;
  if (f) {
    const s = f.setup;
    lines.push(
      `run      ${s.mapId} (rev ${s.mapRevision}) · ${s.vehicle} · ${String(s.launchHour).padStart(2, '0')}:00 · seed ${s.seed} · ${s.quality} · loadout ${s.loadoutId}`,
      `build    ${f.build.identity} · ABI ${f.build.abi} · wasm ${f.build.wasm} · sim ${f.build.sim}`,
      `clock    ${f.clock.stepMs.toFixed(4)} ms steps, commits every ${f.clock.commitEvery} · ${f.claim.steps} steps · ${f.respawns.length} respawn(s)`,
    );
  }
  lines.push(`verifier ABI ${v.verifier.abi} · wasm ${v.verifier.wasm} · sim ${v.verifier.sim}`);
  const outcome = v.verified ?? f?.claim ?? null;
  if (outcome) {
    const which = v.verified ? 're-simulated' : 'claimed';
    lines.push(
      '',
      `${which}: finish ${outcome.finishStep === null ? 'not reached' : `step ${outcome.finishStep} = ${ms(outcome.timeMs)}`} · final SWE ${outcome.finalChecksum ?? '—'} · wipeout ${outcome.wipeout ? 'yes' : 'no'}`,
      `pose     ${outcome.pose ? outcome.pose.map((x) => x.toFixed(4)).join(', ') : '—'}`,
    );
    if (v.expedition) {
      const forks = v.expedition.slice(1).map((r) => `${r.channel === 0 ? 'left' : 'right'} (${r.character})`);
      lines.push(`river    depth ${v.expedition.length}${forks.length ? `, by the forks ${forks.join(', ')}` : ''}`);
    }
    if (outcome.splits.length) {
      lines.push('| segment | time | speed m/s | SWE |', '|---|---|---|---|');
      outcome.splits.forEach((sp, i) => {
        lines.push(`| ${sp.segmentIndex} | ${ms(sp.tMs)} | ${sp.speed.toFixed(2)} | ${outcome.checksums[i] ?? '—'} |`);
      });
    }
  }
  lines.push('', `verdict  ${v.verdict.toUpperCase()}${v.wallMs ? ` (${(v.wallMs / 1000).toFixed(1)} s wall)` : ''}`);
  for (const r of v.reasons) lines.push(`  - ${r}`);
  return lines.join('\n');
}
