/**
 * PhysicsPerfMonitor — the cost of the page's Rapier step (#657 C). Mount inside <PhysicsStage>.
 *
 * Observes the `world.step` trace span SimCore's `physics-world` system brackets around the one
 * `world.step()` call, so this is the engine's own cost, not the level upkeep or anything else in
 * the frame. Every SAMPLE_INTERVAL steps it pushes avg / p95 / max to physicsPerfMetrics (the DOM
 * DebugPanel) and the `physicsPerf` debug tap (`pnpm profile:physics`). Renders nothing.
 */
import { useEffect } from 'react';
import { usePhysics } from '../physics/PhysicsStage';
import { WORLD_STEP_SPAN } from '../physics/rapierWorldSimSystem';
import { setDebugTap } from './debugTaps';
import { updatePhysicsPerfMetrics } from './physicsPerfMetrics';
import { observeTraceSpan } from './trace/traceProbe';

const SAMPLE_INTERVAL = 60; // physics steps between metric snapshots

const round = (ms: number) => Math.round(ms * 100) / 100;

export default function PhysicsPerfMonitor() {
  const { world, level } = usePhysics();

  useEffect(() => {
    let samples: number[] = [];
    return observeTraceSpan(WORLD_STEP_SPAN, (stepMs) => {
      samples.push(stepMs);
      if (samples.length < SAMPLE_INTERVAL) return;
      const sorted = samples.sort((a, b) => a - b);
      samples = [];
      const snapshot = {
        avgStepMs: round(sorted.reduce((sum, v) => sum + v, 0) / sorted.length),
        p95StepMs: round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!),
        maxStepMs: round(sorted[sorted.length - 1]!),
        sampleCount: sorted.length,
        rigidBodyCount: world.bodies.len(),
        colliderCount: world.colliders.len(),
        activeCollisionTriangles: level.floorTriangles(),
      };
      updatePhysicsPerfMetrics(snapshot);
      setDebugTap('physicsPerf', snapshot);
    });
  }, [world, level]);

  return null;
}
