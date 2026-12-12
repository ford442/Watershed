/**
 * vehicleModeRun.ts — the run's vehicle mode, its event log and the swimmer's meters (#624 A / C).
 *
 * One `vehicle-mode` slot per run (src/sim/core/runScope.ts): a restart drops it and the next
 * run starts aboard, and a headless process running N runs holds N. Written only by SimCore's
 * `vehicle-swimmer` system (swimmer/swimmerSimSystem.ts), at `SIM_DT`; read by the raft's step
 * (who paddles), the HUD (cue, meters, offers), the ghost export (`vehicleEvents`) and a headless
 * report (the counts).
 *
 * The log: one `{ step, mode }` per transition, `step` being SimCore's step index since the
 * run's last reset (the ghost's own clock starts there too, so a replay lines up on it). It is
 * capped, and a run reset (restart, respawn) empties it, as the hazard log is.
 */
import { defineRunState, type Run } from '../sim/core/runScope';
import { createVehicleModeState, resetVehicleModeState, type VehicleModeState } from './vehicleMode';
import type { VehicleEvent, VehicleMode } from '../systems/vehicle/vehicleModeTypes';

/** Most transitions a run records (a ghost field; the rest are dropped, the counts still count). */
export const VEHICLE_EVENTS_MAX = 512;

/** The swimmer's meters, 0–1 (the HUD's, and the swim step's). */
export interface SwimMeters {
  /** Breath left: 1 full, 0 out of air. Drains under the surface, refills above it. */
  breath: number;
  /** Cold taken in the water: 0 none, 1 hypothermic (the swim is lost, unless non-lethal). */
  cold: number;
}

/** A portage the raft is in reach of, as the HUD offers it. */
export interface PortageOffer {
  segmentIndex: number;
  seconds: number;
}

export interface VehicleModeRunState {
  machine: VehicleModeState;
  events: VehicleEvent[];
  meters: SwimMeters;
  /** The portage on offer this step, or null. */
  offer: PortageOffer | null;
  /** The swimmer is within the climb's reach of the hull (distance and relative speed). */
  near: boolean;
  /** Bumps on every transition and cue (HUD subscribers poll it). */
  version: number;
}

const slot = defineRunState('vehicle-mode', (): VehicleModeRunState => ({
  machine: createVehicleModeState(),
  events: [],
  meters: { breath: 1, cold: 0 },
  offer: null,
  near: false,
  version: 0,
}));

/** The run's slot (the active run's unless one is named). */
export function vehicleModeRun(run?: Run): VehicleModeRunState {
  return slot(run);
}

/** The mode now. A run that never mounted a raft reads 'raft' (the machine's start). */
export function getVehicleMode(run?: Run): VehicleMode {
  return slot.peek(run)?.machine.mode ?? 'raft';
}

/** Append a transition to the log. */
export function recordVehicleEvent(rs: VehicleModeRunState, step: number, mode: VehicleMode): void {
  rs.version += 1;
  if (rs.events.length >= VEHICLE_EVENTS_MAX) return;
  rs.events.push({ step, mode });
}

/** The run's transitions so far (a copy; the ghost export and the replay check read it). */
export function getRecordedVehicleEvents(run?: Run): VehicleEvent[] {
  const rs = slot.peek(run);
  return rs ? rs.events.map((e) => ({ step: e.step, mode: e.mode })) : [];
}

/** Back aboard with an empty log and full meters (a run reset). */
export function resetVehicleModeRun(rs: VehicleModeRunState): void {
  resetVehicleModeState(rs.machine);
  rs.events.length = 0;
  rs.meters.breath = 1;
  rs.meters.cold = 0;
  rs.offer = null;
  rs.near = false;
  rs.version += 1;
}

/** What the HUD draws, read once a frame (no allocation; the fields are the slot's). */
export interface VehicleModeView {
  mode: VehicleMode;
  /** The capsize cue is up (warning glyph and word). */
  capsizeWarning: boolean;
  meters: Readonly<SwimMeters>;
  offer: Readonly<PortageOffer> | null;
  /** In the water within the climb's reach of the hull (the HUD's "climb aboard" hint). */
  nearRaft: boolean;
  /** Climb progress 0–1 while reboarding. */
  climb: number;
  /** Carry progress 0–1 while on a portage. */
  carry: number;
  version: number;
}

// run-state: scratch — rewritten by every getVehicleModeView call before it is returned
const view: VehicleModeView = {
  mode: 'raft',
  capsizeWarning: false,
  meters: { breath: 1, cold: 0 },
  offer: null,
  nearRaft: false,
  climb: 0,
  carry: 0,
  version: 0,
};

/** The HUD's view of the active run, or null before a raft has stepped. Shared object: read, do not keep. */
export function getVehicleModeView(climbSec: number): VehicleModeView | null {
  const rs = slot.peek();
  if (!rs) return null;
  const m = rs.machine;
  view.mode = m.mode;
  view.capsizeWarning = m.mode === 'raft' && m.cueTime > 0;
  view.meters = rs.meters;
  view.offer = m.mode === 'raft' ? rs.offer : null;
  view.nearRaft = rs.near;
  view.climb = m.mode === 'reboarding' && climbSec > 0 ? Math.min(1, m.climbTime / climbSec) : 0;
  view.carry = m.mode === 'portage' && m.portageSeconds > 0 ? Math.min(1, m.modeTime / m.portageSeconds) : 0;
  view.version = rs.version;
  return view;
}
