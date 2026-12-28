/**
 * vortexSimSystem.ts — an authored whirlpool's pull on the vehicle, as a SimCore system (#660 C).
 *
 * `VortexForceSystem.tsx` used to add this field's impulses from a `useFrame` in TrackManager, on
 * R3F's frame delta. Two things followed: a headless run never felt a whirlpool at all (so the
 * verifier would have rejected every honest run through the Hydro Dam's Vortex Chamber, and the
 * balance baselines raced down a river without one), and on the page it kept pulling a paused hull.
 * It is `vortex` in SimCore's registry now: the page, a replay and a headless run step this.
 *
 * Per segment with a `vortex` in its config: the funnel's centripetal pull, swirl and suction
 * (physics/vortexForces.ts, pure), at a strength the segment's forecast state and flow give.
 *
 * Authority (#397): a segment whose swirl is authored as a live `hydroEvents` vortex already has
 * it in the SWE `u,w` the hull samples. Those segments are skipped: one field, one owner.
 *
 * Order 97: after the vehicle's step (95) and its tuner (96), before the frame's water forces.
 * Sound goes out as a `vortex-enter` cue; the host plays it (hooks/useVortexSim).
 */
import * as THREE from 'three';
import type { SimSystem } from '../../sim/core/SimCore';
import { computeVortexForces, effectiveVortexStrength, resolveVortexConfig } from '../../physics/vortexForces';
import { shouldApplyAuthoredVortexImpulse } from '../../physics/waterForceAuthority';
import type { RapierBody } from '../../physics/rapierTypes';
import { pathLateral } from '../../utils/segmentSampler';
import { gameEvents } from '../events/GameEvents';
import { getActiveLaunchHour, getRunMap } from '../journey/runSession';
import type { SegmentData } from '../map/ChunkManager';
import type { VortexConfig } from '../map/MapSystem';
import { hydroVortexSegments, parseHydroEvents } from './hydroEvents';

export const VORTEX_SIM_ORDER = 97;
export const VORTEX_SIM_ID = 'vortex';

/** Impulse (N·s) per unit of force and step: the scale the field was tuned at. */
const FORCE_TO_IMPULSE = 0.016;

export interface VortexBinding {
  /** The mounted vehicle's body, or null (the step is skipped). */
  getBody(): RapierBody | null;
  /** The treadmill's live segments. */
  getSegments(): readonly SegmentData[];
}

export function createVortexSimSystem(binding: VortexBinding): SimSystem {
  const center = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();
  const impulse = { x: 0, y: 0, z: 0 };
  let inside = false;
  /** Segments whose vortex the SWE field owns at this run's hour; read on the first step. */
  let sweOwned: ReadonlySet<number> | null = null;

  const readSweOwned = (): ReadonlySet<number> => {
    try {
      return hydroVortexSegments(parseHydroEvents(getRunMap().levelData.hydroEvents), getActiveLaunchHour());
    } catch {
      return new Set();
    }
  };

  /** The funnel's centre: on the water surface at the authored `centerT`, offset across the channel. */
  const placeCenter = (segment: SegmentData, authored: VortexConfig): void => {
    const t = THREE.MathUtils.clamp(authored.centerT ?? 0.55, 0, 1);
    segment.segmentPath.getPoint(t, center);
    segment.segmentPath.getTangent(t, tangent).normalize();
    pathLateral(tangent, lateral);
    center.addScaledVector(lateral, authored.lateralOffset ?? 0);
  };

  return {
    id: VORTEX_SIM_ID,
    order: VORTEX_SIM_ORDER,
    reset() {
      inside = false;
      sweOwned = null;
    },
    step(ctx, dt) {
      if (ctx.paused) return;
      const body = binding.getBody();
      if (!body) return;
      sweOwned ??= readSweOwned();
      const at = body.translation();
      let applied = false;
      let peak = 0;
      for (const segment of binding.getSegments()) {
        const authored = segment.config?.vortex as VortexConfig | undefined;
        if (!authored || !segment.segmentPath) continue;
        if (!shouldApplyAuthoredVortexImpulse(segment.id, sweOwned)) continue;
        placeCenter(segment, authored);
        const strength = effectiveVortexStrength(segment.segmentState ?? 'Normal', segment.flowSpeed);
        peak = Math.max(peak, strength);
        const pull = computeVortexForces(at, center, resolveVortexConfig(authored), strength);
        if (!pull.inside) continue;
        const scale = dt * 60 * FORCE_TO_IMPULSE;
        impulse.x = pull.force.x * scale;
        impulse.y = pull.force.y * scale;
        impulse.z = pull.force.z * scale;
        body.applyImpulse(impulse, true);
        impulse.x = pull.torque.x * scale;
        impulse.y = pull.torque.y * scale;
        impulse.z = pull.torque.z * scale;
        body.applyTorqueImpulse(impulse, true);
        applied = true;
      }
      if (applied && !inside) gameEvents.emit('vortex-enter', { strength: peak });
      inside = applied;
    },
  };
}
