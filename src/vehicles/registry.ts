/**
 * registry.ts — what each vehicle is (#659 A), as data.
 *
 * The one table the menus, the HUD, the run tallies, the ghost and the harness read instead of
 * asking "is it the raft?". A new vehicle is a `VehicleKind`, its own folder, and a row in three
 * tables: here, its mount in vehicleChunks.ts, its body and rig in rigs.ts.
 *
 * A leaf: types and constants only, so menus and pure modules can import it without pulling a
 * vehicle's code.
 */
import { WATER_PHYSICS } from '../constants/waterPhysics';
import { WATER_FORCE_IMPULSE_SCALE } from '../physics/waterForceAuthority';
import type { PlainKey } from '../i18n/i18n';
import type { LessonId } from '../systems/lessons/lessonTypes';
import type { VehicleKind } from './vehicleKind';

/** A hull as the water-force bridge sees it: one body in one flow sample (systems/water/waterForceBridge.ts). */
export interface VehicleWaterHull {
  /** Model mass (kg) and displaced volume (m³). */
  readonly mass: number;
  readonly volume: number;
  readonly dragCoefficient: number;
  /** m², across and along the hull. */
  readonly frontalArea: number;
  readonly sideArea: number;
  /** Of the water's turbulence. */
  readonly turbulenceScale: number;
  /** Force (N) → impulse per second on its Rapier body. */
  readonly impulseScale: number;
}

export interface VehicleDescriptor {
  readonly labelKey: PlainKey;
  /** The line shown where a map offers this vehicle only. */
  readonly onlyKey: 'menu.vehicle.onlyRunner' | 'menu.vehicle.onlyRaft' | 'menu.vehicle.onlyKayak';
  /** Floats: the water-surface envelope, soaking, and a segment's "you need a boat". */
  readonly floats: boolean;
  /** Paddles with two sides: the touch paddle buttons and analog triggers. */
  readonly paddles: boolean;
  /** Has the overboard / swim / reboard / portage flow (#624). */
  readonly swims: boolean;
  /** The shared vehicle tuner (drift, wall ride, damping, boosts) shapes it; else its own model is all. */
  readonly tuned: boolean;
  /** Where the ghost's (and a subject camera's) orientation comes from. */
  readonly ghostPose: 'camera' | 'hull';
  /** Records an edge-angle channel in the ghost (codec v7). */
  readonly edgeChannel: boolean;
  /**
   * Who turns the river into forces on the hull: the water-force bridge, for this hull, or the
   * vehicle's own sim system (the kayak reads the field along its keel, #659 B; the bridge only
   * publishes its water datum).
   */
  readonly waterForces: VehicleWaterHull | 'own';
  /** The HUD under the score: survival bars, or the paddler's readouts. */
  readonly hud: 'survival' | 'raft' | 'kayak';
  /** A capsize is rolled upright with a timed Jump (so touch keeps the button). */
  readonly rolls: boolean;
  /**
   * Whose ghosts it races: its bests, splits and PB ghost key apart under this name, and a rival
   * of another class is withheld. '' is the class the runner and the raft have always shared.
   */
  readonly ghostClass: '' | 'kayak';
  /** The Journey unlock that offers it; null = where the map allows it. */
  readonly unlock: 'access.kayak' | null;
  /**
   * The taught beats this vehicle takes (systems/lessons): a map's `lessons[]` entry runs on it
   * when its `id` is here.
   */
  readonly lessons: readonly LessonId[];
}

export const VEHICLES: Readonly<Record<VehicleKind, VehicleDescriptor>> = {
  runner: {
    labelKey: 'menu.vehicle.runner',
    onlyKey: 'menu.vehicle.onlyRunner',
    floats: false,
    paddles: false,
    swims: false,
    tuned: true,
    ghostPose: 'camera',
    edgeChannel: false,
    waterForces: {
      mass: 82,
      volume: 0.08,
      dragCoefficient: 1,
      frontalArea: 0.45,
      sideArea: 0.35,
      turbulenceScale: 0.75,
      impulseScale: WATER_FORCE_IMPULSE_SCALE,
    },
    hud: 'survival',
    rolls: false,
    ghostClass: '',
    unlock: null,
    lessons: ['look', 'jump', 'tongue', 'cold', 'wipeout'],
  },
  raft: {
    labelKey: 'menu.vehicle.raft',
    onlyKey: 'menu.vehicle.onlyRaft',
    floats: true,
    paddles: true,
    swims: true,
    tuned: true,
    ghostPose: 'hull',
    edgeChannel: false,
    // Read live: `pnpm campaign --set` tunes WATER_PHYSICS.
    waterForces: {
      get mass() {
        return WATER_PHYSICS.RAFT_MASS;
      },
      get volume() {
        return WATER_PHYSICS.RAFT_VOLUME;
      },
      get dragCoefficient() {
        return WATER_PHYSICS.DRAG_COEFFICIENT;
      },
      get frontalArea() {
        return WATER_PHYSICS.RAFT_WIDTH * WATER_PHYSICS.RAFT_HEIGHT;
      },
      get sideArea() {
        return WATER_PHYSICS.RAFT_LENGTH * WATER_PHYSICS.RAFT_HEIGHT;
      },
      turbulenceScale: 1,
      // The body / model mass ratio.
      get impulseScale() {
        return WATER_PHYSICS.RAFT_WATER_IMPULSE_SCALE;
      },
    },
    hud: 'raft',
    rolls: false,
    ghostClass: '',
    unlock: null,
    lessons: ['paddle', 'tongue', 'overboard'],
  },
  kayak: {
    labelKey: 'menu.vehicle.kayak',
    onlyKey: 'menu.vehicle.onlyKayak',
    floats: true,
    paddles: true,
    swims: true,
    tuned: false,
    ghostPose: 'hull',
    edgeChannel: true,
    waterForces: 'own',
    hud: 'kayak',
    rolls: true,
    ghostClass: 'kayak',
    unlock: 'access.kayak',
    lessons: ['paddle', 'edge', 'tongue', 'roll'],
  },
};

/** True when a segment that forces `forced` accepts a player in `current`: any boat is a boat. */
export function satisfiesForcedVehicle(current: VehicleKind, forced: VehicleKind): boolean {
  return current === forced || (VEHICLES[forced].floats && VEHICLES[current].floats);
}
