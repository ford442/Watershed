/**
 * raftParticles.ts — the raft's foam and shed-spray spawners, split from
 * raftPhysicsRuntime.ts. Each draws from the raft's own seeded stream (`rt.random`).
 */
import * as THREE from 'three';
import { PADDLE, SHED, COLLISION } from '../constants';
import type { RapierBody, Vec3Like } from '../../../physics/rapierTypes';
import { bodyQuaternion, _offset, _velocity, type RaftRuntimeCtx } from './raftRuntimeCtx';

/**
 * Spawn a foam particle for paddle visual feedback
 */
export function spawnFoamParticle(rt: RaftRuntimeCtx, body: RapierBody, side: 'left' | 'right') {
  const pos = body.translation();
  const offset = _offset
    .set(side === 'left' ? -1.2 : 1.2, -0.2, side === 'left' ? 0.5 : -0.5)
    .applyQuaternion(bodyQuaternion(body));

  rt.deps.foamParticles.spawn({
    x: pos.x + offset.x,
    y: pos.y + offset.y,
    z: pos.z + offset.z,
    vx: (rt.random() - 0.5) * 0.5,
    vy: rt.random() * 0.3,
    vz: (rt.random() - 0.5) * 0.5,
    life: PADDLE.FOAM_LIFETIME,
    size: 0.15 + rt.random() * 0.1,
  });
}

/** Linear RGB of the shed spray (#e0f0ff). */
const SHED_COLOR = new THREE.Color('#e0f0ff');
/** Shed spray falls slowly — the old per-frame `velocity.y -= 1.5·dt`. */
const SHED_GRAVITY = -1.5;

/**
 * Goal 2: Spawn a water-shedding particle trailing the raft
 * Particle size and spread scale with current speed for velocity-reactive VFX
 */
export function spawnShedParticle(rt: RaftRuntimeCtx, body: RapierBody) {
  const pos = body.translation();
  const rot = bodyQuaternion(body);
  const bodyVel = body.linvel();
  const speed = Math.sqrt(bodyVel.x * bodyVel.x + bodyVel.z * bodyVel.z);
  const speedFactor = Math.min(1, (speed - SHED.MIN_SPEED) / (SHED.SPEED_REF - SHED.MIN_SPEED));

  // Spawn at the stern (raft moves -Z, so stern is +Z relative to raft)
  const stern = _offset.set(0, -0.1, 1.6).applyQuaternion(rot);
  const px = pos.x + stern.x + (rt.random() - 0.5) * (0.8 + speedFactor * 0.6); // wider spread at speed
  const py = pos.y + stern.y + rt.random() * 0.2;
  const pz = pos.z + stern.z + (rt.random() - 0.5) * (0.4 + speedFactor * 0.3);

  // Velocity opposes raft motion + slight upward arc, stronger at speed
  const vel = _velocity.set(
    (rt.random() - 0.5) * (0.6 + speedFactor * 0.8),
    0.3 + rt.random() * (0.4 + speedFactor * 0.4),
    0.5 + rt.random() * (0.5 + speedFactor * 0.5),
  ).applyQuaternion(rot);

  rt.deps.shedParticles.spawn({
    x: px, y: py, z: pz,
    vx: vel.x, vy: vel.y, vz: vel.z,
    life: SHED.LIFETIME,
    size: SHED.SIZE_BASE + speedFactor * SHED.SIZE_SPEED_SCALE + rt.random() * 0.03,
    gravity: SHED_GRAVITY,
    r: SHED_COLOR.r, g: SHED_COLOR.g, b: SHED_COLOR.b,
  });
}

/**
 * Spawn a burst of shed particles at a wall contact point.
 * Gives the "shedding water on hard impact" feel without a full particle system.
 */
export function spawnContactBurst(rt: RaftRuntimeCtx, contactPoint: Vec3Like, impactForce: number) {
  const forceFactor = Math.min(1, impactForce / COLLISION.IMPACT_FORCE_SCALE);
  const count = Math.floor(COLLISION.CONTACT_BURST_COUNT * forceFactor) + 4;

  for (let i = 0; i < count; i++) {
    const angle = rt.random() * Math.PI * 2;
    const speed = 1.5 + rt.random() * 3.0 * forceFactor;
    rt.deps.shedParticles.spawn({
      x: contactPoint.x + (rt.random() - 0.5) * 0.4,
      y: contactPoint.y + 0.1,
      z: contactPoint.z + (rt.random() - 0.5) * 0.4,
      vx: Math.cos(angle) * speed,
      vy: 0.8 + rt.random() * 2.0 * forceFactor,
      vz: Math.sin(angle) * speed,
      life: SHED.LIFETIME * (0.6 + rt.random() * 0.6),
      size: SHED.SIZE_BASE * 1.5 + rt.random() * 0.06 * forceFactor,
      gravity: SHED_GRAVITY,
      r: SHED_COLOR.r, g: SHED_COLOR.g, b: SHED_COLOR.b,
    });
  }
}
