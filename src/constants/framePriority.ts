/**
 * framePriority.ts — the R3F priority of every frame hook the sim's state depends on, in the
 * order a headless step runs them (`sim/headless/stepHeadless.ts`): after SimCore (−90), before
 * the default-0 subscribers, which only draw.
 *
 * Explicit because equal priorities run in mount order, and mount order is not fixed: the raft and
 * the kayak are lazy chunks, and a player's river validates its level before its treadmill mounts.
 * A hook that mounted late would run a step off the headless order, and a recorded run would not
 * verify (#660).
 */

/** Every vehicle's camera follow: the water window, the splash and the treadmill read where it went. */
export const VEHICLE_FOLLOW_PRIORITY = -50;
/** The water's textures, from the field SimCore's `water` stepped. */
export const WATER_FRAME_PRIORITY = -40;
/** The splash particles, on the camera's frame. */
export const SPLASH_FRAME_PRIORITY = -39;
/** The treadmill, on the camera the follow just moved. */
export const TREADMILL_FRAME_PRIORITY = -30;
/** The lifecycle's store mirror and out-of-bounds check, on the segment the treadmill entered. */
export const LIFECYCLE_FRAME_PRIORITY = -20;
