/**
 * runReport.ts — one headless run, measured (#577 D.1).
 *
 * `runReport(spec)` builds a run (createHeadlessRun) of the map's vehicle or the one the spec
 * names, puts a named pilot in it (pilots/registry: a runner's or a raft's of that name),
 * and drives it to the map's end the way a player would: on a wipeout it records the death (where,
 * why, when) and respawns as the wipeout screen does (respawnHeadless), until the map is finished,
 * the pilot has died `maxDeaths` times ("gave up"), or `maxFrames` runs out. What it returns is a
 * plain JSON `RunReport`: the number a balance change moves.
 *
 * Time is the run's own clock, never the page's: a respawn on the page resets the ghost clock and
 * the splits (it is a fresh attempt from the checkpoint), so the report keeps a timeline of its
 * own in sim frames from the first step — `timeSec` is the whole run, deaths included, and
 * `splits` are first entries into each segment on that clock.
 *
 * Everything in a report but `wallMs` / `simPerWall` is a pure function of the spec (same map,
 * hour, seed, pilot, overrides → the same report), which is what lets a baseline compare with a
 * tolerance of zero on the counts and 5 % on the time.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type { MapRegistryId } from '../../../maps/registry';
import { runGameStore, type QualityPreset } from '../../../systems/GameState';
import type { RunConditions } from '../../../systems/journey/runSessionTypes';
import { telemetryNowMs } from '../../../utils/wallClock';
import { createHeadlessRun, type HeadlessRun } from '../createHeadlessRun';
import { defaultHeadlessVehicle, type HeadlessVehicle } from '../vehicle';
import type { WatershedNativeModule } from '../../../systems/water/wasmAbi';
import { createNamedPilot, type PilotName } from '../pilots/registry';
import { runUntil, type WipeoutCause } from '../pilots/runUntil';
import { respawnHeadless } from '../respawnHeadless';
import { getLiveAssists, getRunAssistBits, setLiveAssists } from '../../../systems/settings/accessRuntime';
import { NO_ASSISTS, type AssistSettings } from '../../../systems/settings/access';
import { pilotGhostJson } from './pilotGhost';
import type { UserRiver } from '../../../systems/map/userRiverSession';
import { applyTunables } from './tunables';

/** Bump when a field changes meaning; baselines carry it. */
export const RUN_REPORT_SCHEMA = 1;

const SIM_HZ = 60;
/** Frames per sample batch: the ghost's 10 Hz window. */
const SAMPLE_FRAMES = 6;

/** What to run. Missing fields take the campaign defaults (`REPORT_DEFAULTS`). */
export interface RunSpec {
  map: MapRegistryId;
  pilot: PilotName;
  /** The vehicle (default: the map's own, `defaultHeadlessVehicle` — the raft on the delta, else the runner). */
  vehicle?: HeadlessVehicle;
  /** The pilot's own seed index (a novice's noise); default 0. */
  seedIndex?: number;
  /** Launch hour; default 18 (a clear evening, the pilots' day). */
  launchHour?: number;
  conditions?: Partial<RunConditions>;
  /** The map's procedural seed (`?seed=`); default the page's. */
  proceduralSeed?: number;
  quality?: QualityPreset;
  /** Mount the static obstacle colliders (default true: the page has them). */
  obstacleColliders?: boolean;
  /** `--set` overrides, applied for this run only. */
  overrides?: Record<string, number>;
  /** Deaths before the pilot gives up (default 5). */
  maxDeaths?: number;
  /** Sim frames before the run is cut (default 60 000, 16 min 40 s: a novice raft takes 13 min down the delta, #617). */
  maxFrames?: number;
  /** Sim seconds without entering a new segment before the run counts as stalled (default 90). */
  stallSec?: number;
  /** Put the run's `.wsghost` on the report (`ghost`): the last attempt, as the page keeps it. */
  exportGhost?: boolean;
  /**
   * The player's assists for this run (#610: a novice under the non-lethal assist must still
   * finish a hazard map). Absent = none, exactly as an unassisted baseline has always run.
   */
  assists?: Partial<AssistSettings>;
  /** A player's river to run over `map` as its backing map (the Workshop's Verify river, #611 B). */
  river?: UserRiver;
}

type SpecDefaults = Required<Pick<RunSpec, 'seedIndex' | 'launchHour' | 'conditions' | 'quality' | 'obstacleColliders' | 'maxDeaths' | 'maxFrames' | 'stallSec'>>;

export const REPORT_DEFAULTS: Readonly<SpecDefaults> = Object.freeze({
  seedIndex: 0,
  launchHour: 18,
  conditions: Object.freeze({ temperature: 0, snowpackIndex: 0.3 }),
  quality: 'medium',
  obstacleColliders: true,
  maxDeaths: 5,
  maxFrames: 60_000,
  stallSec: 90,
});

/** `stalled`: no new segment for `stallSec` (wedged, or respawned somewhere it cannot leave). */
export type ReportStop = 'finished' | 'gave-up' | 'stalled' | 'maxFrames';

export interface ReportDeath {
  segmentIndex: number;
  cause: WipeoutCause;
  /** Run clock, s. */
  tSec: number;
}

export interface ReportHazard {
  id: string;
  kind: string;
  segmentIndex: number;
  /** Reached `telegraph` (the player was warned). */
  telegraphed: boolean;
  /** Reached `active`. */
  activated: boolean;
  /** Times it hit the player. */
  hits: number;
}

export interface ReportVehicleModes {
  capsizes: number;
  cues: number;
  /** Roll capsizes with no capsize cue raised since the player was last aboard: always 0 (the fairness rule). */
  uncued: number;
  reboards: number;
  portages: number;
  swimSec: number;
}

export interface RunReport {
  schema: number;
  map: MapRegistryId;
  vehicle: HeadlessVehicle;
  pilot: PilotName;
  seedIndex: number;
  launchHour: number;
  quality: QualityPreset;
  overrides: Record<string, number>;
  /** The run's assist bits (`getRunAssistBits`; 0 = unassisted), as its `.wsghost` would carry them. */
  assistBits: number;
  finished: boolean;
  stop: ReportStop;
  /** Run clock at the finish (deaths and respawns included), s; null when not finished. */
  timeSec: number | null;
  /** The segment whose `journeyComplete` ended the run. */
  finishSegment: number | null;
  /** First entry into each segment, run clock. */
  splits: Array<{ segmentIndex: number; tSec: number }>;
  furthestSegment: number;
  deaths: ReportDeath[];
  /** Deaths per segment index (as a string key: JSON). */
  deathsBySegment: Record<string, number>;
  respawns: number;
  /** Seconds with the hull in water (the field's sample at the body reads wet). */
  inWaterSec: number;
  /** Mean / max surface current met while in water, m/s. */
  flowMeanMs: number;
  flowMaxMs: number;
  hazards: {
    telegraphed: number;
    activated: number;
    hits: number;
    /** Activated hazards that never hit the player. */
    survived: number;
    list: ReportHazard[];
  };
  /**
   * The raft's vehicle modes (#624 C): capsizes, capsize cues raised, climbs back aboard, portages
   * taken, seconds in the water. All 0 on a runner run.
   */
  vehicleModes: ReportVehicleModes;
  /** Sim frames stepped. */
  steps: number;
  /** Wall time of the run (build included), ms — the one field that is not a function of the spec. */
  wallMs: number;
  /** Sim seconds per wall second. */
  simPerWall: number;
  /** The run's `.wsghost` JSON when `exportGhost` was asked for (report/pilotGhost.ts). */
  ghost?: string;
}

const round = (value: number, digits = 3): number => {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
};

/** `spec` with every default filled in: what a baseline stores, so a default changing later cannot change what it pins. */
export function resolveRunSpec(spec: RunSpec): Omit<RunSpec, 'exportGhost'> & SpecDefaults & { vehicle: HeadlessVehicle } {
  const { exportGhost: _ghost, map, pilot, vehicle, ...rest } = spec;
  return {
    map,
    pilot,
    vehicle: vehicle ?? defaultHeadlessVehicle(map),
    ...REPORT_DEFAULTS,
    ...rest,
    conditions: { ...REPORT_DEFAULTS.conditions, ...(spec.conditions ?? {}) },
  };
}

/** Run `spec` and measure it. `native` reuses one loaded WASM module across runs (a sweep's worker). */
export async function runReport(spec: RunSpec, native?: WatershedNativeModule): Promise<RunReport> {
  const cfg = { ...REPORT_DEFAULTS, ...spec, vehicle: spec.vehicle ?? defaultHeadlessVehicle(spec.map) };
  const overrides = { ...(spec.overrides ?? {}) };
  const restore = applyTunables(overrides);
  // Set before the run begins, so its run-assist bits (and the .wsghost) carry them.
  const assistsBefore = { ...getLiveAssists() };
  if (spec.assists) setLiveAssists({ ...NO_ASSISTS, ...spec.assists });
  const wallStart = telemetryNowMs();
  let run: HeadlessRun | null = null;
  try {
    run = await createHeadlessRun({
      mapId: cfg.map,
      launchHour: cfg.launchHour,
      conditions: cfg.conditions,
      seed: spec.proceduralSeed,
      quality: cfg.quality,
      obstacleColliders: cfg.obstacleColliders,
      vehicle: cfg.vehicle,
      native,
      ...(spec.river ? { river: spec.river } : {}),
    });
    const report = drive(run, cfg, overrides);
    if (spec.exportGhost) {
      const ghost = pilotGhostJson(run, cfg.pilot);
      if (ghost) report.ghost = ghost;
    }
    report.wallMs = Math.round(telemetryNowMs() - wallStart);
    report.simPerWall = report.wallMs > 0 ? round(report.steps / SIM_HZ / (report.wallMs / 1000), 2) : 0;
    return report;
  } finally {
    run?.dispose();
    restore();
    setLiveAssists(assistsBefore);
  }
}

type ResolvedSpec = RunSpec & SpecDefaults;

function drive(run: HeadlessRun, cfg: ResolvedSpec, overrides: Record<string, number>): RunReport {
  const pilot = createNamedPilot(cfg.pilot, run, cfg.seedIndex);
  const store = runGameStore(run.ctx.run).hook;
  const sec = (frame: number) => round(frame / SIM_HZ);

  const splits: RunReport['splits'] = [];
  const entered = new Set<number>();
  let furthest = -Infinity;
  const hazards = new Map<string, ReportHazard>();
  const hazardOf = (id: string, kind: string, segmentIndex: number): ReportHazard => {
    let h = hazards.get(id);
    if (!h) {
      h = { id, kind, segmentIndex, telegraphed: false, activated: false, hits: 0 };
      hazards.set(id, h);
    }
    return h;
  };
  const modes: ReportVehicleModes = { capsizes: 0, cues: 0, uncued: 0, reboards: 0, portages: 0, swimSec: 0 };
  /** A capsize cue went up since the player was last put aboard. */
  let cued = false;
  let swimFrames = 0;
  let finishFrame: number | null = null;
  /** Run frame of the last first entry into a segment. */
  let progressFrame = 0;

  const offs = [
    run.ctx.events.on('segment-enter', ({ segmentIndex }) => {
      furthest = Math.max(furthest, segmentIndex);
      if (entered.has(segmentIndex)) return;
      entered.add(segmentIndex);
      progressFrame = run.clock.frame;
      splits.push({ segmentIndex, tSec: sec(run.clock.frame) });
    }),
    run.ctx.events.on('hazard-phase', ({ hazardId, kind, segmentIndex, phase }) => {
      const h = hazardOf(hazardId, kind, segmentIndex);
      if (phase === 'telegraph') h.telegraphed = true;
      if (phase === 'active') h.activated = true;
    }),
    run.ctx.events.on('hazard-hit', ({ hazardId, kind, segmentIndex }) => {
      hazardOf(hazardId, kind, segmentIndex).hits += 1;
    }),
    run.ctx.events.on('raft-capsize-cue', () => {
      modes.cues += 1;
      cued = true;
    }),
    run.ctx.events.on('vehicle-mode', ({ to, cause }) => {
      if (to === 'capsizing') {
        modes.capsizes += 1;
        // A hazard's capsize is cued by its telegraph, not the roll cue.
        if (cause === 'roll' && !cued) modes.uncued += 1;
        cued = false;
      } else if (to === 'portage') modes.portages += 1;
      else if (to === 'raft') {
        if (cause === 'climbed') modes.reboards += 1;
        cued = false;
      }
    }),
    store.subscribe((state, prev) => {
      if (finishFrame === null && state.isJourneyComplete && !prev.isJourneyComplete) finishFrame = run.clock.frame;
    }),
  ];

  let wetFrames = 0;
  let flowSum = 0;
  let flowMax = 0;
  const sample = (r: HeadlessRun, frames: number) => {
    if (r.swimmer?.swimmer()) swimFrames += frames;
    const flow = r.water.lastFlow;
    if (!flow?.wet) return;
    wetFrames += frames;
    flowSum += flow.speed * frames;
    flowMax = Math.max(flowMax, flow.speed);
  };

  const deaths: ReportDeath[] = [];
  let respawns = 0;
  let stop: ReportStop = 'maxFrames';
  try {
    for (;;) {
      const left = cfg.maxFrames - run.clock.frame;
      if (left <= 0) break;
      const stallFrames = cfg.stallSec * SIM_HZ;
      const result = runUntil(run, pilot, {
        maxFrames: left,
        batch: SAMPLE_FRAMES,
        onBatch: sample,
        until: (r) => r.clock.frame - progressFrame > stallFrames,
      });
      if (result.finished) {
        stop = 'finished';
        break;
      }
      if (result.stop === 'until') {
        stop = 'stalled';
        break;
      }
      if (result.stop !== 'wipeout' || !result.wipeout) break;
      deaths.push({ segmentIndex: result.wipeout.segmentIndex, cause: result.wipeout.cause, tSec: sec(result.wipeout.frame) });
      if (deaths.length >= cfg.maxDeaths) {
        stop = 'gave-up';
        break;
      }
      respawnHeadless(run);
      respawns += 1;
    }
  } finally {
    for (const off of offs) off();
  }

  const deathsBySegment: Record<string, number> = {};
  for (const d of deaths) deathsBySegment[String(d.segmentIndex)] = (deathsBySegment[String(d.segmentIndex)] ?? 0) + 1;
  const list = [...hazards.values()].sort((a, b) => a.segmentIndex - b.segmentIndex || a.id.localeCompare(b.id));
  const finished = stop === 'finished';

  return {
    schema: RUN_REPORT_SCHEMA,
    map: cfg.map,
    vehicle: run.vehicle,
    pilot: cfg.pilot,
    seedIndex: cfg.seedIndex,
    launchHour: cfg.launchHour,
    quality: cfg.quality,
    overrides,
    assistBits: getRunAssistBits(),
    finished,
    stop,
    timeSec: finished ? sec(finishFrame ?? run.clock.frame) : null,
    finishSegment: run.finish?.segmentIndex ?? null,
    splits,
    furthestSegment: Number.isFinite(furthest) ? furthest : run.map.startIndex,
    deaths,
    deathsBySegment,
    respawns,
    inWaterSec: sec(wetFrames),
    flowMeanMs: wetFrames > 0 ? round(flowSum / wetFrames) : 0,
    flowMaxMs: round(flowMax),
    hazards: {
      telegraphed: list.filter((h) => h.telegraphed).length,
      activated: list.filter((h) => h.activated).length,
      hits: list.reduce((n, h) => n + h.hits, 0),
      survived: list.filter((h) => h.activated && h.hits === 0).length,
      list,
    },
    vehicleModes: { ...modes, swimSec: sec(swimFrames) },
    steps: run.clock.frame,
    wallMs: 0,
    simPerWall: 0,
  };
}
