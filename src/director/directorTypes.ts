/**
 * directorTypes.ts — Director mode's shapes (src/director/, a lazy chunk).
 *
 * Director mode replays a ghost on the fixed scripted clock and renders every
 * frame from a cinematic camera for export. Everything here is presentation:
 * the camera a frame is drawn from never feeds the sim (rendering/viewCamera.ts).
 */

/** A point in world space (metres; Y up, −Z downstream). */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * How a frame is framed.
 *   - `player`: the runner's own first-person camera (no override).
 *   - `chase`: behind and above, looking down the line the ghost takes next.
 *   - `drone`: high and to the side, slowly swinging.
 *   - `water`: low on the water ahead of the player, leapfrogging downstream as they pass.
 *   - `flyby`: parked beside each big drop (a waterfall) as the player goes over; chase between.
 *   - `auto`: cuts between chase / drone / water on a fixed schedule, flyby at every drop.
 *   - `rail`: the run's authored spline (keyframes on the ghost timeline).
 */
export type DirectorCameraMode = 'player' | 'chase' | 'drone' | 'water' | 'flyby' | 'auto' | 'rail';

export const DIRECTOR_CAMERA_MODES: readonly DirectorCameraMode[] = [
  'auto',
  'chase',
  'drone',
  'water',
  'flyby',
  'rail',
  'player',
];

/** Where the camera is, what it looks at, and its vertical field of view (degrees). */
export interface CameraPose {
  position: Vec3;
  target: Vec3;
  fov: number;
}

/** One authored rail keyframe: a pose at a time on the ghost's timeline. */
export interface RailKeyframe {
  /** Ghost time, ms from the run's frame 0. */
  tMs: number;
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

/** Output sizes the Director offers (16:9). */
export const DIRECTOR_RESOLUTIONS = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  '1440p': { width: 2560, height: 1440 },
} as const;

export type DirectorResolution = keyof typeof DIRECTOR_RESOLUTIONS;

/** The fixed export rate: one video frame per sim frame. */
export const DIRECTOR_FPS = 60;

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
