/**
 * hazardRuntime — the body of SimCore's `hazards` system (#522 A), in its own
 * chunk: only a run on a map that authors `hazards[]` fetches it
 * (hazardSimSystem.ts is the entry-side facade that loads and calls it).
 *
 * Each step, per hazard, it samples what the lifecycle reads — live at the
 * launch hour (`ctx.water`), the player's horizontal distance to the anchor
 * (the segment frame + `centerT` / `lateralOffset`), the SWE stage there
 * (`ctx.water.stageAt`) — and steps `hazardLifecycle`. A phase change is
 * emitted as `hazard-phase` (telegraph cues, the ghost's hazard log), a hit as
 * `hazard-hit` after its consequence lands on the survival layer.
 *
 * A hazard whose segment is not
 * on the treadmill has no anchor and so cannot arm (the treadmill holds the
 * segments around the player; nothing far away can reach them anyway).
 *
 * Each step also publishes what the rest of the page reads (hazardLive.ts,
 * #578 A): the discharge an active hazard's `release` adds — sweHost routes it
 * down the chain from the hazard's segment — and the armed / telegraphing /
 * active hazards with their sim-clock countdowns, for the telegraph renderer and
 * the HUD. At most one release runs at a time: the first active one in authored
 * order (registry.contract.test.ts keeps a shipped map from overlapping two).
 */
import type { SimContext } from '../../sim/core/SimCore';
import { fnv1a32 } from '../../math/hash';
import { createRng } from '../../math/random';
import { gameEvents } from '../events/GameEvents';
import { getActiveConditions, shockRunSurvival, getRunMap } from '../journey/runSession';
import { getSegmentFrame, getSegmentFramesVersion, resolveSegmentAnchor } from '../map/segmentFrames';
import {
  createHazardRuntime,
  forceTelegraph,
  hazardPhaseLength,
  hazardPhaseSecondsLeft,
  hazardReleaseDischarge,
  resetHazardRuntime,
  stepHazard,
  type HazardRuntime,
  type HazardStepInput,
} from './hazardLifecycle';
import { isHazardLiveAtHour } from './hazardHours';
import { DEBRIS_STRIDE, planDebris, poseDebris, type DebrisPlan } from './hazardDebris';
import { buildDownstreamPath, type DownstreamPath } from './hazardPath';
import {
  publishHazardRelease,
  publishLiveHazards,
  resetHazardLive,
  type LiveHazard,
  type LiveRelease,
} from './hazardLive';
import {
  HAZARD_DEFAULT_ACTIVE_SECONDS,
  HAZARD_DEFAULT_RADIUS,
  HAZARD_DEFAULT_TELEGRAPH_SECONDS,
  HAZARD_MIN_TELEGRAPH_SECONDS,
  HAZARD_RELEASE_REACH_FRACTION,
} from './hazardTypes';
import { parseHazards } from './parseHazards';
import { initHazardLogListener } from './hazardLog';
import { headDischargeAtHour, ROUTING_NOMINAL_DISCHARGE, type RoutingForecast } from '../water/riverRouter';
import { DEFAULT_FORECAST_INPUTS } from '../../constants/forecast';
import { launchWeatherOf } from '../weather/weatherScript';

/** The day the run's router spins up on (sweHostRouting's `runRoutingForecast`, without the store it reads). */
function runForecast(): RoutingForecast {
  const { temperature, snowpackIndex, weatherScript } = getActiveConditions();
  return { ...DEFAULT_FORECAST_INPUTS, temperature, snowpackIndex, weather: launchWeatherOf(weatherScript) };
}

interface HazardSlot {
  rt: HazardRuntime;
  /** World anchor on the live segment frame; null while the segment is off the treadmill. */
  anchor: [number, number, number] | null;
  /** What the page reads of this hazard while it is up (hazardLive); one object for the run. */
  live: LiveHazard;
  /** A debris hazard's centreline from its anchor down its reach; null off the treadmill / for the other kinds. */
  path: DownstreamPath | null;
  /** The seeded plan of its pieces, drawn when it arms (#610); null before, and after a reset. */
  plan: DebrisPlan | null;
}

/** Metres of path past a debris hazard's reach, so a piece at the edge is still on it. */
const DEBRIS_PATH_MARGIN = 12;

function liveOf(rt: HazardRuntime): LiveHazard {
  const c = rt.config;
  return {
    id: c.id,
    kind: c.kind,
    segmentIndex: c.segmentIndex,
    phase: 'armed',
    secondsLeft: null,
    anchor: null,
    radius: c.radius ?? HAZARD_DEFAULT_RADIUS,
    stage: c.release ? c.release.stage : null,
    ...(c.debris ? { debris: { count: c.debris.count, data: new Float32Array(c.debris.count * DEBRIS_STRIDE) } } : {}),
  };
}

const isUp = (rt: HazardRuntime): boolean =>
  rt.phase === 'armed' || rt.phase === 'telegraph' || rt.phase === 'active';

/** What the facade calls: one step, one run reset. */
export interface HazardStepper {
  step(ctx: SimContext, dt: number): void;
  reset(): void;
  /** Set hazard `id` off on the next step, whatever its trigger or hour says; no-op for an unknown id. */
  force(id: string): void;
}

export function createHazardStepper(): HazardStepper {
  // The log has nothing to hear before a hazard can step, so it wires up here,
  // in this chunk, not at boot.
  initHazardLogListener();
  /** The authored list the slots were built from (re-parsed when the run's map changes). */
  let source: unknown = undefined;
  let slots: HazardSlot[] = [];
  let framesVersion = -1;
  const input: HazardStepInput = { live: false, distance: null, stage: null, flow: null, reachable: true };
  /** The day the router routes (melt, launch weather): read once a run, for a `load` trigger's melt term. */
  let forecast: RoutingForecast | null = null;
  /** Hazards to set off on the next step (`force`). */
  const forced = new Set<string>();
  const releaseScratch: LiveRelease = { segmentIndex: 0, discharge: 0 };

  function syncSlots(): HazardSlot[] {
    const raw = getRunMap().levelData.hazards;
    if (raw !== source) {
      source = raw;
      slots = parseHazards(raw).map((config) => {
        const rt = createHazardRuntime(config);
        return { rt, anchor: null, live: liveOf(rt), path: null, plan: null };
      });
      framesVersion = -1;
      resetHazardLive();
    }
    return slots;
  }

  function refreshAnchors(): void {
    const version = getSegmentFramesVersion();
    if (version === framesVersion) return;
    framesVersion = version;
    for (const slot of slots) {
      const c = slot.rt.config;
      const frame = getSegmentFrame(c.segmentIndex);
      slot.anchor = frame ? resolveSegmentAnchor(frame, { t: c.centerT ?? 0.5, lateral: c.lateralOffset ?? 0 }) : null;
      slot.path = c.debris
        ? buildDownstreamPath(getSegmentFrame, c.segmentIndex, c.centerT ?? 0.5, (c.radius ?? HAZARD_DEFAULT_RADIUS) + DEBRIS_PATH_MARGIN)
        : null;
    }
  }

  /** What the page reads after this step: the release, the countdowns, and (on a change) the list. */
  function publish(changed: boolean): void {
    let release: LiveRelease | null = null;
    for (const slot of slots) {
      const { rt, live } = slot;
      if (!isUp(rt)) continue;
      live.secondsLeft = hazardPhaseSecondsLeft(rt);
      live.phaseSeconds = hazardPhaseLength(rt);
      if (live.anchor !== slot.anchor) {
        live.anchor = slot.anchor;
        changed = true;
      }
      if (release === null) {
        const discharge = hazardReleaseDischarge(rt);
        if (discharge > 0) {
          releaseScratch.segmentIndex = rt.config.segmentIndex;
          releaseScratch.discharge = discharge;
          release = releaseScratch;
        }
      }
    }
    publishHazardRelease(release);
    if (changed) publishLiveHazards(slots.filter((slot) => isUp(slot.rt)).map((slot) => slot.live));
  }

  return {
    step(ctx, dt) {
      if (syncSlots().length === 0) return;
      refreshAnchors();
      const v = ctx.vehicle;
      let changed = false;
      for (const slot of slots) {
        const { rt, anchor } = slot;
        const c = rt.config;
        const force = forced.size > 0 && forced.has(c.id);
        if (rt.phase === 'spent' && !force) continue;
        input.live = isHazardLiveAtHour(c, ctx.water.launchHour, ctx.water.hydroEvents);
        input.distance = anchor && v.posOk ? Math.hypot(v.x - anchor[0], v.z - anchor[2]) : null;
        input.stage =
          anchor && rt.phase === 'armed' && c.trigger.type === 'stage' ? ctx.water.stageAt(anchor[0], anchor[2]) : null;
        // A span under load fails sooner on a melt hour: the head hydrograph at this sim instant.
        if (rt.phase === 'armed' && c.trigger.type === 'load') {
          forecast ??= runForecast();
          input.flow = headDischargeAtHour(ctx.water.launchHour + ctx.time / 3600, forecast) / ROUTING_NOMINAL_DISCHARGE;
        } else {
          input.flow = null;
        }
        // A release reaches the player once its water has: the stage under them
        // is up. No field there (Low quality, off the window): the radius decides.
        input.reachable = true;
        if (c.debris && slot.plan && slot.path) {
          // Debris reaches the player only by overlapping them (#610): the jam holds and the
          // span hangs until the hazard turns active, then the pieces go by the sim clock.
          const active = rt.phase === 'active';
          const reached = poseDebris(
            slot.plan,
            c.debris,
            slot.path,
            active ? rt.phaseTime + dt : -1,
            c.radius ?? HAZARD_DEFAULT_RADIUS,
            v.posOk ? v.x : 1e9,
            v.posOk ? v.z : 1e9,
            slot.live.debris!.data,
          );
          input.reachable = reached;
        } else if (rt.phase === 'active' && c.release && v.posOk && input.distance !== null && input.distance <= (c.radius ?? HAZARD_DEFAULT_RADIUS)) {
          const here = ctx.water.stageAt(v.x, v.z);
          input.reachable = here === null || here >= c.release.stage * HAZARD_RELEASE_REACH_FRACTION;
        }

        const event = force ? forceTelegraph(rt) : stepHazard(rt, input, dt);
        if ((event === 'armed' || force) && c.debris && slot.path) {
          // The pieces are drawn once, from one draw of the run's stream and the hazard's id, so
          // the jam the player sees while it telegraphs is the one that lets go.
          const stream = createRng((fnv1a32(c.id) ^ Math.floor(ctx.rng() * 0x1_0000_0000)) >>> 0);
          slot.plan = planDebris(c.kind, c.debris, c.activeSeconds ?? HAZARD_DEFAULT_ACTIVE_SECONDS, stream);
          poseDebris(slot.plan, c.debris, slot.path, -1, c.radius ?? HAZARD_DEFAULT_RADIUS, 1e9, 1e9, slot.live.debris!.data);
        }
        if (event === null) continue;
        if (event !== 'hit') {
          changed = true;
          if (isUp(rt)) slot.live.phase = rt.phase as LiveHazard['phase'];
        }
        if (event === 'hit') {
          const wetness = c.consequence?.wetness ?? 0;
          const chill = c.consequence?.chill ?? 0;
          if (wetness > 0 || chill > 0) shockRunSurvival({ wetness, chill });
          gameEvents.emit('hazard-hit', { hazardId: c.id, kind: c.kind, segmentIndex: c.segmentIndex, wetness, chill });
        } else {
          gameEvents.emit('hazard-phase', {
            hazardId: c.id,
            kind: c.kind,
            segmentIndex: c.segmentIndex,
            phase: event,
            anchor: anchor ? { x: anchor[0], y: anchor[1], z: anchor[2] } : null,
            ...(event === 'telegraph'
              ? {
                  warnSeconds: Math.max(
                    HAZARD_MIN_TELEGRAPH_SECONDS,
                    c.telegraphSeconds ?? HAZARD_DEFAULT_TELEGRAPH_SECONDS,
                  ),
                }
              : {}),
          });
        }
      }
      forced.clear();
      publish(changed);
    },
    force(id) {
      forced.add(id);
    },
    reset() {
      forced.clear();
      for (const slot of slots) {
        resetHazardRuntime(slot.rt);
        slot.live.phase = 'armed';
        slot.live.secondsLeft = null;
        slot.live.phaseSeconds = null;
        slot.plan = null;
        slot.live.debris?.data.fill(0);
      }
      forecast = null;
      resetHazardLive();
    },
  };
}
