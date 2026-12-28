/**
 * LaunchScoringSession.ts — Runtime launch-session state for shelf air-time scoring.
 *
 * Air-time accumulates in physics-step time (world.timestep), not render frames.
 * Transient flight state lives in module scope. The session is sim code — the
 * vehicle steps call it — so it never touches the store or persistence
 * (#556 A): it emits `launch-started` (the tier prediction popup) and
 * `launch-scored` (a valid landing's reward), and `launchRewards.ts` applies
 * them to the store and the run bests in the browser.
 */

import {
  calculateAirTimeScore,
  horizontalDistance,
  MIN_GAP_HORIZONTAL,
  predictLaunchTierLabel,
  type Vec3,
} from './scoreLaunch';
import { VEHICLE_TUNING } from '../../constants/vehicleTuning';
import { gameEvents } from '../events/GameEvents';
import { VEHICLES } from '../../vehicles/registry';
import { defineRunState } from '../../sim/core/runScope';
import type { VehicleKind } from '../../vehicles/vehicleKind';

export type ContactSurface = 'terrain' | 'water' | 'airborne';

const SLAB_ENTITY_ID = 'seg14-shelf';
const LEFT_GROUND_DEBOUNCE_STEPS = 3;
const LANDING_DEBOUNCE_STEPS = 2;

interface ActiveLaunch {
  sessionId: string;
  startStep: number;
  launchPos: Vec3;
  pendingAirTime: number;
  hasLeftGround: boolean;
  airborneSteps: number;
  landingDebounceSteps: number;
  bodyHandle: number;
  wallContactDuringFlight: boolean;
}

const launchState = defineRunState('launch-scoring', () => ({
  launch: null as ActiveLaunch | null,
  physicsStep: 0,
  shelfLaunchListenerAttached: false,
}));

export function bumpLaunchPhysicsStep(): number {
  const ls = launchState();
  ls.physicsStep += 1;
  return ls.physicsStep;
}

export function hasActiveLaunch(): boolean {
  const ls = launchState();
  return ls.launch !== null;
}

/** Measured air-time once the ascent debounce has cleared (for imperative HUD reads). */
export function getActiveLaunchAirSeconds(): number {
  const ls = launchState();
  if (!ls.launch?.hasLeftGround) return 0;
  return ls.launch.pendingAirTime;
}

export function startLaunch(args: {
  sessionId: string;
  startStep: number;
  launchPos: Vec3;
  bodyHandle: number;
  downstreamSpeed: number;
}): void {
  const ls = launchState();
  if (ls.launch) return;

  ls.launch = {
    sessionId: args.sessionId,
    startStep: args.startStep,
    launchPos: { ...args.launchPos },
    pendingAirTime: 0,
    hasLeftGround: false,
    airborneSteps: 0,
    landingDebounceSteps: 0,
    bodyHandle: args.bodyHandle,
    wallContactDuringFlight: false,
  };

  gameEvents.emit('launch-started', {
    labelKey: predictLaunchTierLabel(args.downstreamSpeed, VEHICLE_TUNING.shelfLaunch.speedThreshold),
  });
}

export function accumulateAir(physicsDt: number): void {
  const ls = launchState();
  if (!ls.launch || !Number.isFinite(physicsDt) || physicsDt <= 0) return;
  ls.launch.pendingAirTime += physicsDt;
}

export function recordLaunchWallContact(): void {
  const ls = launchState();
  if (!ls.launch?.hasLeftGround) return;
  ls.launch.wallContactDuringFlight = true;
}

export function cancelLaunch(): void {
  const ls = launchState();
  ls.launch = null;
}

function commitActiveLaunch(landPos: Vec3, landedInSplashWater: boolean): void {
  const ls = launchState();
  if (!ls.launch) return;

  const launch = ls.launch;
  ls.launch = null;

  const clearedGap = horizontalDistance(launch.launchPos, landPos) >= MIN_GAP_HORIZONTAL;
  const result = calculateAirTimeScore(
    launch.pendingAirTime,
    landedInSplashWater,
    clearedGap,
    launch.wallContactDuringFlight,
  );

  if (result.score <= 0) return;

  gameEvents.emit('launch-scored', {
    tier: result.tier,
    score: result.score,
    comboDelta: result.comboDelta,
    clean: result.clean,
    airTimeSec: launch.pendingAirTime,
  });
}

export function tickLaunchScoring(input: {
  physicsDt: number;
  bodyHandle: number;
  position: Vec3;
  contactSurface: ContactSurface;
  vehicle: VehicleKind;
}): void {
  const ls = launchState();
  if (!ls.launch || ls.launch.bodyHandle !== input.bodyHandle) return;

  const launch = ls.launch;
  const isAirborne = input.contactSurface === 'airborne';

  if (!launch.hasLeftGround) {
    if (isAirborne) {
      launch.airborneSteps += 1;
      if (launch.airborneSteps >= LEFT_GROUND_DEBOUNCE_STEPS) {
        launch.hasLeftGround = true;
      }
    } else {
      launch.airborneSteps = 0;
    }
    return;
  }

  if (isAirborne) {
    accumulateAir(input.physicsDt);
    launch.landingDebounceSteps = 0;
    return;
  }

  const validLanding =
    (input.vehicle === 'runner' &&
      (input.contactSurface === 'terrain' || input.contactSurface === 'water')) ||
    (VEHICLES[input.vehicle].floats && input.contactSurface === 'water');

  if (!validLanding) {
    launch.landingDebounceSteps = 0;
    return;
  }

  launch.landingDebounceSteps += 1;
  if (launch.landingDebounceSteps >= LANDING_DEBOUNCE_STEPS) {
    commitActiveLaunch(input.position, input.contactSurface === 'water');
  }
}

export function notifyShelfLaunchImpulse(args: {
  bodyHandle: number;
  launchPos: Vec3;
  downstreamSpeed: number;
}): void {
  const step = bumpLaunchPhysicsStep();
  const sessionId = `${args.bodyHandle}-${SLAB_ENTITY_ID}-${step}`;

  startLaunch({
    sessionId,
    startStep: step,
    launchPos: args.launchPos,
    bodyHandle: args.bodyHandle,
    downstreamSpeed: args.downstreamSpeed,
  });
}

/** Wire the shelfLaunch game event → scoring session (call once at app boot). */
export function initShelfLaunchScoringListener(): void {
  const ls = launchState();
  if (ls.shelfLaunchListenerAttached) return;
  ls.shelfLaunchListenerAttached = true;

  gameEvents.on('shelfLaunch', notifyShelfLaunchImpulse);
}

export function resetLaunchScoringSession(): void {
  const ls = launchState();
  ls.launch = null;
  ls.physicsStep = 0;
}
