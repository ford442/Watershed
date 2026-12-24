/**
 * PhysicsStage — the page's Rapier world (#657 C).
 *
 * Holds one `PhysicsHost` (createPhysicsHost: the world a headless run steps too) for everything
 * under it and registers its two SimCore systems. It suspends until Rapier's wasm is in. The page
 * mounts it once per run (browserRestart.ts remounts the tree), so a restart is a new world.
 */
import { createContext, lazy, Suspense, use, useContext, useEffect, useState, type ReactNode } from 'react';
import { runSimCore } from '../sim/core/SimCore';
import { createPhysicsHost, disposePhysicsHost } from './createPhysicsHost';
import { loadRapier, type Rapier } from './rapierModule';
import { createPhysicsEventsSimSystem, createRapierWorldSimSystem, type PhysicsHost } from './rapierWorldSimSystem';

// run-state: session — a lazy component, the same in every run
const PhysicsDebugLines = lazy(() => import('../debug/PhysicsDebugLines'));

export interface PhysicsStageValue extends PhysicsHost {
  readonly rapier: Rapier;
}

const PhysicsContext = createContext<PhysicsStageValue | null>(null);

/** The page's world, its level and the Rapier module. Stable for the stage's life. */
export function usePhysics(): PhysicsStageValue {
  const value = useContext(PhysicsContext);
  if (!value) throw new Error('usePhysics must be used inside <PhysicsStage>');
  return value;
}

/** The stage's world, or null outside one (a segment drawn by a tool or a test). */
export function useOptionalPhysics(): PhysicsStageValue | null {
  return useContext(PhysicsContext);
}

export function PhysicsStage({ debug = false, children }: { debug?: boolean; children?: ReactNode }) {
  const rapier = use(loadRapier());
  const [value] = useState<PhysicsStageValue>(() => ({ rapier, ...createPhysicsHost(rapier) }));

  useEffect(() => {
    const core = runSimCore();
    const offWorld = core.register(createRapierWorldSimSystem(value));
    const offEvents = core.register(createPhysicsEventsSimSystem(value.level));
    return () => {
      offWorld();
      offEvents();
      // Children clean up after their parent on an unmount, and they still hold bodies in this world.
      queueMicrotask(() => disposePhysicsHost(value));
    };
  }, [value]);

  return (
    <PhysicsContext.Provider value={value}>
      {children}
      {debug && (
        <Suspense fallback={null}>
          <PhysicsDebugLines />
        </Suspense>
      )}
    </PhysicsContext.Provider>
  );
}
