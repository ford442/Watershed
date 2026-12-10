/**
 * hazardTypes — what a map authors as `hazards[]`, and the lifecycle a hazard runs (#522 A).
 *
 * A hazard is a set-piece the river throws at the player that *reads the
 * simulated water*: a log jam that breaks on the dam pulse, an ice bridge that
 * cracks with melt, a release surge down a spillway, a storm's flash flood.
 * This module is the skeleton every one of them shares. Per-kind look, sound
 * and tuning (#522 B) sit on top of it and do not change the lifecycle:
 *
 *   dormant ──(live at the launch hour, player within armDistance)──▶ armed
 *   armed   ──(trigger fires)──────────────────────────────────────▶ telegraph
 *   telegraph ──(telegraphSeconds ≥ HAZARD_MIN_TELEGRAPH_SECONDS)───▶ active
 *   active  ──(activeSeconds)──────────────────────────────────────▶ spent
 *
 * `spent` is terminal for the run; a run reset puts every hazard back to
 * `dormant`. A hazard that is not live at the run's launch hour (its `hours`,
 * or the hours of the `hydroEventId` it follows) never leaves `dormant`.
 *
 * Every clock here is SimCore's fixed step — never the wall clock — so a
 * replay of a run reaches every transition on the same step.
 */

export const HAZARD_KINDS = ['logJam', 'iceBridge', 'damRelease', 'flashFlood'] as const;
export type HazardKind = (typeof HAZARD_KINDS)[number];

export const HAZARD_PHASES = ['dormant', 'armed', 'telegraph', 'active', 'spent'] as const;
export type HazardPhase = (typeof HAZARD_PHASES)[number];

/**
 * The shortest warning a hazard may give before it becomes dangerous (#522
 * acceptance). The schema's minimum and the parser's clamp both use it.
 */
export const HAZARD_MIN_TELEGRAPH_SECONDS = 1.5;
export const HAZARD_DEFAULT_TELEGRAPH_SECONDS = 2.5;
export const HAZARD_DEFAULT_ACTIVE_SECONDS = 6;
/** Horizontal metres from the anchor within which a live hazard arms. */
export const HAZARD_DEFAULT_ARM_DISTANCE = 150;
/** Horizontal metres from the anchor an active hazard reaches the player within. */
export const HAZARD_DEFAULT_RADIUS = 8;

/**
 * What fires an armed hazard. Deterministic on the sim clock and the sampled
 * world:
 *
 *  - `proximity` — the player comes within `distance` m (horizontal) of the anchor.
 *  - `stage`     — the SWE stage η at the anchor reaches `above` m (a flood, a
 *                  surge front arriving). With `distance`, the player must also
 *                  be that close. With no SWE field (Low quality) the stage is
 *                  unknown and, when `distance` is given, the trigger falls back
 *                  to proximity so the hazard still happens.
 *  - `delay`     — `seconds` after the hazard armed (a siren on a schedule).
 *  - `load`      — a span that fails under load (#610, the ice bridge): while
 *                  the player is within `distance` m it takes strain at 1 per
 *                  second, times `1 + meltGain × (flow − meltAbove)` when the
 *                  hour's melt `flow` runs above `meltAbove` (meltwater
 *                  undercutting the abutments). It gives way once the strain
 *                  reaches `seconds`. `flow` is the head hydrograph the router
 *                  routes, as a multiple of its nominal discharge
 *                  (`headDischargeAtHour / ROUTING_NOMINAL_DISCHARGE`): known
 *                  at every quality, unlike the SWE stage at an anchor 100 m
 *                  out of the window. Strain never builds without the player
 *                  under it, so a warm afternoon brings the span down sooner,
 *                  never unseen.
 */
export type HazardTrigger =
  | { type: 'proximity'; distance: number }
  | { type: 'stage'; above: number; distance?: number }
  | { type: 'delay'; seconds: number }
  | { type: 'load'; distance: number; seconds: number; meltAbove?: number; meltGain?: number };

/** A `load` trigger's melt term when the map names none: flow over nominal starts to tell, gently. */
export const HAZARD_DEFAULT_MELT_ABOVE = 1;
export const HAZARD_DEFAULT_MELT_GAIN = 1;

/**
 * Share of a release's authored `stage` the water under the player must reach
 * before the active release can reach them: the surge has to arrive, not just
 * the hour. With no SWE field (Low quality) the radius alone decides.
 */
export const HAZARD_RELEASE_REACH_FRACTION = 0.5;

/**
 * How far a kind's release recedes over its active phase (#610): a dam's gates
 * hold their opening (0), but water a jam held back, or a storm's runoff, peaks
 * as it arrives and drains away — the discharge ends at `1 - recession` of its
 * peak before the gates close. A flash flood is a hydrograph, not a valve.
 */
export const HAZARD_RELEASE_RECESSION: Readonly<Partial<Record<HazardKind, number>>> = {
  logJam: 0.7,
  flashFlood: 0.6,
};

/** Seconds a release's gates take to open at the start of `active` (and to close at its end). */
export const HAZARD_DEFAULT_RELEASE_RAMP_SECONDS = 2;

/**
 * Water an active hazard sends down the river (#578 A): a dam's open gates.
 * The discharge joins the routed chain at the top of the hazard's segment
 * (riverRouter `setRelease`, the same lateral plane the weather's runoff uses),
 * so the SWE window's upstream edge, the water mesh and the hull all read the
 * one routed stage — it is not a scripted wave.
 */
export interface HazardRelease {
  /** Discharge the open gates add, m³/s. */
  discharge: number;
  /** Seconds to open at the start of `active` and to close at its end (default 2). */
  rampSeconds?: number;
  /**
   * The stage (m above the still water sheet) the release raises its reach to:
   * where the telegraph's wall band and water-edge decal are drawn. Authored,
   * and pinned to the router's own rating at the hazard's hours by
   * hydroContrast.test.ts, so the band shows where the water will actually reach.
   */
  stage: number;
}

/**
 * Debris an active hazard throws down the channel (#610): the logs of a jam
 * that has let go, the chunks of an ice bridge that has failed. Sim state like
 * everything else here: where each piece goes is a pure function of the run's
 * seeded stream (drawn once, on the step the hazard turns `active`) and the sim
 * clock (hazardDebris.ts), so a replay meets every piece in the same place.
 * The player is reached when a piece overlaps them — never by the radius alone.
 */
export interface HazardDebris {
  /** Pieces, 1–12. */
  count: number;
  /**
   * logJam: metres per second a log travels downstream. iceBridge: metres per
   * second a chunk falls (its drop takes `ICE_DROP_HEIGHT / speed`).
   */
  speed: number;
  /** Radius of a piece, metres — what the player must clear. */
  size: number;
  /** Half-width of the lanes the pieces take across the channel, metres. */
  spread: number;
}

/** The kinds that carry debris, and what a map that names none gets (#610). */
export const HAZARD_DEBRIS_DEFAULTS: Readonly<Partial<Record<HazardKind, HazardDebris>>> = {
  logJam: { count: 6, speed: 7, size: 1.4, spread: 7 },
  iceBridge: { count: 8, speed: 6, size: 2.2, spread: 8 },
};
export const HAZARD_MAX_DEBRIS = 12;

/** What an active hazard does to a player it reaches: the survival layer, never an instant reset. */
export interface HazardConsequence {
  /** Wetness added, 0–1 (survivalState.wetness). */
  wetness?: number;
  /** Core temperature taken, 0–1 (survivalState.coreTemp). */
  chill?: number;
}

export interface HazardConfig {
  /** Unique within the map; the ghost's hazard log is keyed on it. */
  id: string;
  kind: HazardKind;
  segmentIndex: number;
  /** Path parameter of the anchor along its segment, 0–1 (default 0.5). */
  centerT?: number;
  /** Metres right of the centreline (negative = left bank). */
  lateralOffset?: number;
  /** Reach of the active hazard, metres horizontal. */
  radius?: number;
  /** Launch hours (0–23) the hazard is live. Omit / empty = always (unless it follows a hydro event). */
  hours?: number[];
  /**
   * The `hydroEvents[]` id this hazard follows: it is live exactly when that
   * event is live at the launch hour (the dam's surge, the storm's inflow), so
   * the water and the set-piece can never disagree about the hour.
   */
  hydroEventId?: string;
  armDistance?: number;
  trigger: HazardTrigger;
  telegraphSeconds?: number;
  activeSeconds?: number;
  consequence?: HazardConsequence;
  /** Water the hazard releases while active (a dam's gates); absent = none. */
  release?: HazardRelease;
  /** Debris the active hazard throws (logJam, iceBridge: defaults when a map names none). */
  debris?: HazardDebris;
}

/** One line of a run's hazard log: a phase entered, or the player reached. Rides in the `.wsghost`. */
export interface HazardLogEntry {
  hazardId: string;
  event: HazardPhase | 'hit';
  /** Ghost clock (ms) when it happened — the clock splits are read off. */
  tMs: number;
}

export function isHazardKind(value: unknown): value is HazardKind {
  return typeof value === 'string' && (HAZARD_KINDS as readonly string[]).includes(value);
}
