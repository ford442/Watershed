/**
 * kayakTuning.ts — the kayak's numbers (#659 B). Plain objects (not `as const`) so a balance run
 * can `--set` them; listed in experience/simTunables.ts, so a change moves the sim fingerprint.
 */

/** The body: low, narrow and light (`PHYSICS.GRAVITY` acts on it as on the raft). */
export const KAYAK = {
  MASS: 1.2,
  HALF_WIDTH: 0.3,
  HALF_LENGTH: 1.35,
  LINEAR_DAMPING: 0.05,
  /** Yaw only: pitch and roll are locked (the hull's lean is the roll machine's, not Rapier's). */
  ANGULAR_DAMPING: 1.8,
  /** Slick, as the raft's: a grounded hull must still answer the paddle. */
  FRICTION: 0,
  /** The hull never travels faster than this across the ground (m/s). */
  SPEED_CAP: 13,
  RESTITUTION: 0.15,
};

/** The river on the hull: forces at points along the keel (kayakWater.ts). */
export const KAYAK_WATER = {
  /**
   * The solver's surface velocity, scaled: a hull this light answers a current the raft barely
   * feels, and the eddy lines need to be felt through it.
   */
  CURRENT_GAIN: 2.5,
  /** Grip along the keel (1/m): acceleration per (m/s)² of water past the hull. */
  LONG_GRIP: 0.03,
  /** …plus this much per m/s (1/s), so a hull left in slack water does stop. */
  LONG_GRIP_LINEAR: 0.18,
  /** Grip across the keel (1/m): the hull goes where it points. */
  LAT_GRIP: 1.4,
  /** …and linear (1/s). */
  LAT_GRIP_LINEAR: 2.2,
  /** Extra lateral grip, as a fraction, on a fully edged hull (the chine bites). */
  EDGE_GRIP: 0.6,
  /**
   * How much more the stern grips than the bow (share at the very ends): the hull tracks the way
   * it is paddled instead of swinging broadside when it outruns the water.
   */
  SKEG: 0.5,
  /** A point is `submergedRatio` of this at rest: it floats half in. */
  FLOAT_RATIO: 0.5,
  /** Lift never passes this many times the weight (a hull plunging off a ledge). */
  MAX_LIFT: 2.5,
  /** Vertical velocity lost per second while the hull touches water. */
  HEAVE_DAMPING: 9,
  /** Downward speed (m/s) at which meeting the water is a hull slap. */
  SLAP_SPEED: 2.5,
  /** Downslope share of gravity along the water surface, at full current. */
  SLOPE_GAIN: 0.5,
  /** Water speed (m/s) at which the slope pushes in full; slack water (an eddy) barely pushes. */
  SLOPE_CURRENT: 1.5,
  /** The surface is never taken as steeper than this (rise over run): a fall is a fall. */
  MAX_SLOPE: 1.2,
};

export const KAYAK_PADDLE = {
  /** Speed one stroke adds (m/s). */
  STROKE_DV: 1,
  /** A stroke with the hull out of the water only finds rock. */
  DRY_SCALE: 0.25,
  /** A reverse stroke is weaker. */
  REVERSE_SCALE: 0.7,
  /** Seconds between strokes while the paddle is held. */
  PERIOD: 0.42,
  /** Where the blade enters, from the hull's centre (m): out to the side and a little ahead. */
  BLADE_X: 0.7,
  BLADE_Z: -0.25,
  /** A one-sided stroke also sweeps the bow away from the blade: yaw rate added (rad/s). */
  SWEEP: 0.8,
  /** W alone alternates blades close to the hull: little turn. */
  TANDEM_BLADE_X: 0.18,
  /** Strokes fade to nothing as the hull's speed through the water nears this (m/s). */
  MAX_SPEED: 14,
};

export const KAYAK_EDGE = {
  /** Full edge (deg). */
  MAX_DEG: 32,
  /** How fast the hips get there (1/s). */
  RATE: 7,
  /** Yaw acceleration per rad of edge per m/s of forward speed (rad/s² ): the carve. */
  CARVE: 0.55,
  /** Speed through the water (m/s) past which an edged hull turns no faster. */
  CARVE_SPEED: 4,
  /** How far edging slides the keel points toward the edged side (m). */
  KEEL_SHIFT: 0.22,
  /** How much of the end points' grip a full edge gives up (the ends lift: it turns faster). */
  END_RELEASE: 0.5,
};

/**
 * Balance and the roll (kayakRoll.ts). `drive` is how hard the water is turning the hull over,
 * in degrees of lean per second; the paddler takes back `STIFFNESS` of the lean each second.
 */
export const KAYAK_ROLL = {
  STIFFNESS: 2,
  /** Lean per second per m/s of water pushing across the hull, edged correctly or not at all. */
  FLOW_GAIN: 22,
  /** A flat hull's share of that; a full upstream edge takes it to 1 + this, a downstream one to 0. */
  FLAT_EXPOSURE: 0.45,
  UPSTREAM_EXPOSURE: 0.95,
  /** …and per m/s of difference between the water under the bow and under the stern. */
  SHEAR_GAIN: 10,
  /** A sideways knock: degrees of lean per m/s lost in one step… */
  IMPACT_GAIN: 9,
  /** …over this much. */
  IMPACT_MIN: 1.5,
  /** The capsize cue rises at this lean (deg)… */
  CUE_DEG: 45,
  /** …and clears below this one. */
  CUE_CLEAR_DEG: 34,
  CAPSIZE_DEG: 72,
  CAPSIZE_HOLD_SEC: 0.25,
  /** No capsize until the cue has been up this long (s). */
  CUE_LEAD_SEC: 0.4,
  /** Over, tucking, before the window opens (s): a snap now is wasted. */
  SETUP_SEC: 0.45,
  /** The hip-snap window (s). */
  WINDOW_SEC: 0.8,
  /** No capsize for this long after a roll, or after climbing back in (s). */
  GRACE_SEC: 2,
};

/** A hull hung up on rocks: paddling hops it off. */
export const KAYAK_BEACHED = {
  /** Less than this far (m) from where it was, for this long, with the paddle working. */
  DISTANCE: 5,
  /** …or wholly out of the water and slower than this (m/s): a bank, not a fall. */
  DRY_SPEED: 4,
  AFTER_SEC: 3,
  /** Longer in an eddy, where holding station against a stroke is the point. */
  EDDY_AFTER_SEC: 8,
  /** The hop (m/s): up, and toward the channel. */
  UP: 5,
  ALONG: 4,
  /** After this many hops that did not free the hull, it is floated back onto the channel. */
  HOPS: 3,
  /** Metres from the first hop that count as free again. */
  CLEAR: 8,
  /** …as it is after this long (s) paddling without getting any further down the river. */
  NO_PROGRESS_SEC: 25,
  /** How high above the water (m) a carried hull is set down. */
  SET_DOWN: 0.6,
  /** How far down the centreline (samples) the hop aims. */
  LOOKAHEAD: 4,
  /** The fastest the bow is swung downstream (rad/s). */
  SPIN: 3,
};

/** When an eddy catch and a peel-out are called (feedback only: nothing is pushed by them). */
export const KAYAK_EDDY = {
  /** The current under the hull must have been at least this (m/s, after the gain)… */
  MIN_CURRENT: 0.7,
  /** …and fall below this share of it… */
  SLACK_SHARE: 0.45,
  /** …with the hull itself this slow (m/s), for a catch. */
  CATCH_SPEED: 1.2,
  /** A peel-out: back in the current and moving this fast (m/s). */
  PEEL_SPEED: 2.4,
  /** Time constant (s) over which the fastest current met is forgotten. */
  MEMORY_SEC: 6,
  /** This far (m) from where it was caught, the hull has left the eddy. */
  LEAVE: 6,
};
