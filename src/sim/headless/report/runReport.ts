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
import { runGameStore } from '../../../systems/GameState';
import type { QualityPreset } from '../../../systems/session/sessionStore';
import type { RunConditions } from '../../../systems/journey/runSessionTypes';
import { telemetryNowMs } from '../../../utils/wallClock';
import { findSegmentFrameAt, getSegmentFrames, type SegmentFrame } from '../../../systems/map/segmentFrames';
import { createHeadlessRun, type HeadlessRun } from '../createHeadlessRun';
import { readHeadless } from '../stepHeadless';
import { defaultHeadlessVehicle } from '../vehicle';
import type { WatershedNativeModule } from '../../../systems/water/wasmAbi';
import { createNamedPilot, type PilotName } from '../pilots/registry';
import { runUntil, type WipeoutCause } from '../pilots/runUntil';
import { respawnHeadless } from '../respawnHeadless';
import type { Channel } from '../../../systems/expedition/channelPlan';
import type { ExpeditionStart } from '../../../systems/expedition/expeditionRoute';
import { getExpeditionView, type ExpeditionEnd, type ExpeditionView, type ReachTaken } from '../../../systems/expedition/expeditionRun';
import { getLessonView } from '../../../systems/lessons/lessonRun';
import { getLiveAssists, getRunAssistBits, setLiveAssists } from '../../../systems/settings/accessRuntime';
import { NO_ASSISTS, type AssistSettings } from '../../../systems/settings/access';
import { pilotGhostJson } from './pilotGhost';
import type { UserRiver } from '../../../systems/map/userRiverSession';
import { applyTunables } from './tunables';
import type { VehicleKind } from '../../../vehicles/vehicleKind';

/** Bump when a field changes meaning; baselines carry it. */
export const RUN_REPORT_SCHEMA = 1;

const SIM_HZ = 60;
/** Frames per sample batch: the ghost's 10 Hz window. */
const SAMPLE_FRAMES = 6;
/** Batches between two points of a traced line (0.3 s: a few metres at speed). */
const TRACE_BATCHES = 3;

/** What to run. Missing fields take the campaign defaults (`REPORT_DEFAULTS`). */
export interface RunSpec {
  map: MapRegistryId;
  pilot: PilotName;
  /** The vehicle (default: the map's own, `defaultHeadlessVehicle` — the raft on the delta, else the runner). */
  vehicle?: VehicleKind;
  /** The pilot's own seed index (a novice's noise); default 0. */
  seedIndex?: number;
  /** Launch hour; default 18 (a clear evening, the pilots' day). */
  launchHour?: number;
  conditions?: Partial<RunConditions>;
  /** The map's procedural seed (`?seed=`); default the page's. */
  proceduralSeed?: number;
  quality?: QualityPreset;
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
  /**
   * Put the line the pilot took on the report (`trace`), with where it died and where it stopped:
   * the Workshop's Verify draws it (#658 C). Off for baselines, whose reports it would only swell.
   */
  tracePath?: boolean;
  /**
   * The expedition (#684): the reach the run starts at, and how many it is to run before the report
   * calls it finished (default: none, it goes on until its warmth or its time is gone).
   */
  expedition?: ExpeditionSpec;
  /** A player's river to run over `map` as its backing map (the Workshop's Verify river, #611 B). */
  river?: UserRiver;
}

type SpecDefaults = Required<Pick<RunSpec, 'seedIndex' | 'launchHour' | 'conditions' | 'quality' | 'maxDeaths' | 'maxFrames' | 'stallSec'>>;

export const REPORT_DEFAULTS: Readonly<SpecDefaults> = Object.freeze({
  seedIndex: 0,
  launchHour: 18,
  conditions: Object.freeze({ temperature: 0, snowpackIndex: 0.3 }),
  quality: 'medium',
  maxDeaths: 5,
  maxFrames: 60_000,
  stallSec: 90,
});

export interface ExpeditionSpec extends ExpeditionStart {
  reaches?: number;
  forks?: readonly Channel[];
}

/** An expedition's side of the report. */
export interface ReportExpedition {
  depth: number;
  reaches: Array<Pick<ReachTaken, 'depth' | 'channel' | 'character' | 'biome' | 'forecast' | 'segments'>>;
  warmth: number;
  /** Seconds left on the clock. */
  time: number;
  /** The least warmth and time the run was down to (a fork gives some of each back). */
  low: { warmth: number; time: number };
  caches: number;
  over: ExpeditionEnd | null;
}

/** `gave-up`: too many deaths, or an expedition whose warmth or time is gone (`expedition.over`). `stalled`: no new segment for `stallSec` (wedged, or respawned somewhere it cannot leave). */
export type ReportStop = 'finished' | 'gave-up' | 'stalled' | 'maxFrames';

export interface ReportDeath {
  segmentIndex: number;
  cause: WipeoutCause;
  /** Run clock, s. */
  tSec: number;
}

/**
 * A place on the river: segment index, path t (0–1), metres off the centreline and metres above
 * it, by the canyon tile's convention (a cross-section is a line of constant Z, lateral is world X).
 * Not world metres: a trace holds on a river whose segments moved (an edit upstream of them).
 */
export type RiverPoint = [segment: number, t: number, lateral: number, rise: number];

function riverPointOn({ index, samples }: SegmentFrame, at: { x: number; y: number; z: number }): RiverPoint {
  const last = samples.length - 1;
  let i = 0;
  while (i < last - 1 && samples[i + 1]![2] > at.z) i += 1;
  const a = samples[i]!;
  const b = samples[i + 1]!;
  const dz = b[2] - a[2];
  const k = dz === 0 ? 0 : Math.min(1, Math.max(0, (at.z - a[2]) / dz));
  return [
    index,
    round((i + k) / last, 3),
    round(at.x - (a[0] + (b[0] - a[0]) * k), 2),
    round(at.y - (a[1] + (b[1] - a[1]) * k), 2),
  ];
}

/** Where the run went (`tracePath`). */
export interface ReportTrace {
  /** One line per attempt: a respawn starts a new one, so no line joins a death to it. */
  legs: RiverPoint[][];
  /** Where each of `deaths` happened, in the same order. */
  deaths: RiverPoint[];
  /** Where the run ended: its finish, or where the pilot was left standing. */
  end: RiverPoint;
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
  vehicle: VehicleKind;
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
  expedition?: ReportExpedition;
  /** The taught beats (systems/lessons), on a map that has them: passed without a skip, of all. */
  lessons?: { done: number; total: number; skipped: number; learned: boolean };
  /** Sim frames stepped. */
  steps: number;
  /** Wall time of the run (build included), ms — the one field that is not a function of the spec. */
  wallMs: number;
  /** Sim seconds per wall second. */
  simPerWall: number;
  /** The line taken, when `tracePath` was asked for. */
  trace?: ReportTrace;
  /** The run's `.wsghost` JSON when `exportGhost` was asked for (report/pilotGhost.ts). */
  ghost?: string;
}

const round = (value: number, digits = 3): number => {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
};

/** `spec` with every default filled in: what a baseline stores, so a default changing later cannot change what it pins. */
export function resolveRunSpec(spec: RunSpec): Omit<RunSpec, 'exportGhost' | 'tracePath'> & SpecDefaults & { vehicle: VehicleKind } {
  const { exportGhost: _ghost, tracePath: _trace, map, pilot, vehicle, ...rest } = spec;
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
      vehicle: cfg.vehicle,
      native,
      expedition: spec.expedition,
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

const expeditionReport = (view: Readonly<ExpeditionView>, low: ReportExpedition['low']): ReportExpedition => ({
  depth: view.depth,
  reaches: view.reaches.map(({ depth, channel, character, biome, forecast, segments }) => ({ depth, channel, character, biome, forecast, segments })),
  warmth: round(view.warmth),
  time: round(view.time, 1),
  low: { warmth: round(low.warmth), time: round(low.time, 1) },
  caches: view.caches,
  over: view.over,
});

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
  const trace: ReportTrace | null = cfg.tracePath ? { legs: [[]], deaths: [], end: [0, 0, 0, 0] } : null;
  let batches = 0;
  let lastPoint: RiverPoint = [0, 0, 0, 0];
  const riverPoint = (at: { x: number; y: number; z: number }): RiverPoint => {
    const frame = findSegmentFrameAt(readHeadless(run, getSegmentFrames), at);
    if (frame) lastPoint = riverPointOn(frame, at);
    return lastPoint;
  };
  const here = () => riverPoint(run.body.translation());
  const expedition = () => getExpeditionView(run.ctx.run);
  const reachesAsked = cfg.expedition?.reaches ?? Infinity;
  const ranReaches = () => expedition().reaches.length > reachesAsked;
  const low = { warmth: 1, time: Infinity };
  const sample = (r: HeadlessRun, frames: number) => {
    const { warmth, time } = expedition();
    if (!ranReaches()) Object.assign(low, { warmth: Math.min(low.warmth, warmth), time: Math.min(low.time, time) });
    if (trace && batches++ % TRACE_BATCHES === 0) trace.legs[trace.legs.length - 1]!.push(here());
    if (r.swimmer?.swimmer()) swimFrames += frames;
    const flow = r.water.last?.flow;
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
        until: (r) => r.clock.frame - progressFrame > stallFrames || ranReaches(),
      });
      if (result.finished || ranReaches()) {
        stop = expedition().over ? 'gave-up' : 'finished';
        break;
      }
      if (result.stop === 'until') {
        stop = 'stalled';
        break;
      }
      if (result.stop !== 'wipeout' || !result.wipeout) break;
      // A wipeout a lesson asked for (systems/lessons) is not a death.
      if (getLessonView(run.ctx.run).bailed) {
        respawnHeadless(run);
        continue;
      }
      deaths.push({ segmentIndex: result.wipeout.segmentIndex, cause: result.wipeout.cause, tSec: sec(result.wipeout.frame) });
      if (trace) {
        const at = riverPoint(result.wipeout.position);
        trace.legs[trace.legs.length - 1]!.push(at);
        trace.legs.push([]);
        trace.deaths.push(at);
      }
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

  if (trace) {
    trace.end = here();
    // The last leg reaches the end; a run cut by its last death has an empty one.
    const last = trace.legs[trace.legs.length - 1]!;
    if (last.length > 0) last.push(trace.end);
    else trace.legs.pop();
  }

  const deathsBySegment: Record<string, number> = {};
  for (const d of deaths) deathsBySegment[String(d.segmentIndex)] = (deathsBySegment[String(d.segmentIndex)] ?? 0) + 1;
  const list = [...hazards.values()].sort((a, b) => a.segmentIndex - b.segmentIndex || a.id.localeCompare(b.id));
  const finished = stop === 'finished';
  const taught = getLessonView(run.ctx.run);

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
    ...(taught.total > 0
      ? {
          lessons: {
            done: taught.index - taught.skipped,
            total: taught.total,
            skipped: taught.skipped,
            learned: taught.complete && taught.skipped === 0,
          },
        }
      : {}),
    ...(cfg.map === 'expedition' ? { expedition: expeditionReport(expedition(), low) } : {}),
    ...(trace ? { trace } : {}),
    steps: run.clock.frame,
    wallMs: 0,
    simPerWall: 0,
  };
}
