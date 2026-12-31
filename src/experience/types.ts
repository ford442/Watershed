import type { DebugStageController } from '../debug/debugStages';

/** Rapier rigid-body surface used by runner/raft vehicles and screenshot harness. */
export interface VehicleRigidBodyRef {
  translation: () => { x: number; y: number; z: number };
  linvel: () => { x: number; y: number; z: number };
  rotation?: () => { x: number; y: number; z: number; w: number };
  applyImpulse?: (impulse: { x: number; y: number; z: number }, wake: boolean) => void;
  setTranslation: (pos: { x: number; y: number; z: number }, wake: boolean) => void;
  setLinvel: (vel: { x: number; y: number; z: number }, wake: boolean) => void;
  setAngvel: (vel: { x: number; y: number; z: number }, wake: boolean) => void;
  /** Rapier's free slot; the runner keeps its physics debug snapshot here. */
  userData?: unknown;
}


export interface InnerExperienceProps {
  debug?: DebugStageController;
  physicsDebug?: boolean;
  wireframeDebug?: boolean;
  cleanTest?: boolean;
  /**
   * When false, skip Physics / track / vehicles so the Start Menu stays responsive.
   * Cold boot previously locked the main thread building 7 trimesh segments under the menu.
   */
  worldEnabled?: boolean;
  /** Active campaign map — shared with StartMenu / URL resolver. */
  mapId?: import('../maps/registry').MapRegistryId | undefined;
  /** Called when continue / menu selection changes the active map. */
  onMapChange?: ((mapId: import('../maps/registry').MapRegistryId) => void) | undefined;
  /** Start the same run again on a fresh page run (Pause → Restart). */
  onRestartRun?: (() => void) | undefined;
  /** An expedition's results → another river (#684). */
  onNewExpedition?: ((seed: number) => void) | undefined;
  /** Journey-complete → return to StartMenu. */
  onReturnToMenu?: (() => void) | undefined;
  /** Frozen launch hour selected pre-run (0–23). */
  launchHour?: number | undefined;
}

export interface ExperienceProps extends InnerExperienceProps {
  rendererPreference?: import('../rendering/types').RendererPreference;
}
