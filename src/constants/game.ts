export const WATER_LEVEL = 0.5;
export const WALL_WATERLINE_Y = 13;

// =============================================================================
// SCIENTIFIC PHYSICS CONSTANTS (from Wolfram Alpha)
// =============================================================================

/** Gravitational acceleration (m/s²) */
export const GRAVITY = 9.80665;

export const PLAYER_SPAWN = {
    /** Slightly above glacier riverbed (~Y -8) to reduce initial drop / penetration. */
    position: [0, -6, -10] as const,
    fallbackCamera: [0, -5.2, -10] as const,
};

export const GENERATION = {
    THRESHOLD: 150,
    MAX_ACTIVE_SEGMENTS: 7,
    POOL_SIZE: 10,
    RECYCLE_MARGIN: 70,
} as const;

export const REACH_API_BASE = '/api/reaches';

export const PHYSICS = {
    GRAVITY: -20,
    RIVER_FLOW_FORCE: 14,
    WATER_IMPULSE_SCALE: 1,
    // Buoyancy: ρ_water * V_displaced * g = 1000 * 0.3 * 9.8 ≈ 2940 N (scaled for gameplay)
    RAFT_BUOYANCY: 2940,
    // Drag coefficient: ~0.47 for turbulent flow around blunt body
    RAFT_DRAG: 0.47,
} as const;

export const RAFT = {
    WATER_LEVEL: WATER_LEVEL,
    HEIGHT: 0.3,           // 0.3m raft height
    WIDTH: 2,              // 2m width  
    LENGTH: 3,             // 3m length
    VOLUME: 1.8,           // Total volume: 2 * 3 * 0.3 = 1.8 m³
    MASS: 150,             // Raft mass (kg) - gives slight positive buoyancy
    
    // Buoyancy: ρ_water * V_displaced * g = 1000 * 1.8 * 9.8 ≈ 17640 N max
    // Scaled for gameplay balance: 2940 N
    BUOYANCY_MAX_FORCE: 2940,
    
    /**
     * The hull's drag coefficient in forces.cpp (#617 A). One number sets both how hard the current
     * grips the raft (flow push ∝ Cd · relative speed²) and how fast paddling can drive it (drag ∝
     * Cd · speed²). A blunt body's 0.47 held the raft in every riffle and backwater; 0.03 let it
     * paddle but the delta's 0.3 m/s current no longer moved it. At 0.12 it drifts downstream on the
     * current alone and paddles to about 4 m/s with `PADDLE_THRUST_FORCE`.
     */
    DRAG_COEFFICIENT: 0.12,
    
    // Cross-sectional area for drag calculation (m²)
    DRAG_AREA_FRONT: 0.6,  // HEIGHT * WIDTH = 0.3 * 2
    DRAG_AREA_SIDE: 0.9,   // HEIGHT * LENGTH = 0.3 * 3
    
    TURBULENCE_FREQ: 2.0,
    TURBULENCE_AMP: 0.15,
    TIP_THRESHOLD_SPEED: 3,
    TIP_SUBMERGE_THRESHOLD: 0.5,
    TIP_FORCE_MAGNITUDE: 8,
    /** Calm-water (delta) tip/turbulence scale — keeps raft stable on wide marsh flow. */
    CALM_TIP_SCALE: 0.35,
    CALM_TURBULENCE_SCALE: 0.4,
    CALM_TIP_THRESHOLD_SPEED: 5.5,
    ROTATION_DAMPING: 0.95,
    /** Vertical velocity a hull in the water loses per second (#617 A; raftPhysicsRuntime's heave). */
    HEAVE_DAMPING: 30,
    /**
     * Rapier damping on the raft's body (page, Rapier worker and headless alike). Water drag
     * (forces.cpp) is the raft's real resistance; this is only a settle. At 2.0 it ate the current
     * and every stroke within a second, and the hull never left the delta's spawn (#617 A).
     */
    LINEAR_DAMPING: 0.05,
    ANGULAR_DAMPING: 2.5,
    /**
     * The hull's contact response, on every physics path (#617 A). Friction 0 combined by `Min`:
     * a raft skids over the gravel of a riffle instead of gripping it — the delta's riffles carry
     * 0–0.3 m of water at its low hours, and a gripping hull stopped dead on the first one.
     */
    HULL_FRICTION: 0,
    HULL_RESTITUTION: 0.4,
    RIGHTING_THRESHOLD_DEG: 45,
    RIGHTING_TORQUE: 15,
    DANGER_THRESHOLD_DEG: 70,
    DANGER_TIME: 1.0,
    RESET_HEIGHT: 2,
    /** Stroke impulse per second of stroke, on the 2.568 kg body (#617 A: 14 could not move it off the spawn). */
    PADDLE_THRUST_FORCE: 180,
    PADDLE_TORQUE_FORCE: 120,
    PADDLE_FOAM_PARTICLE_COUNT: 8,
    PADDLE_FOAM_LIFETIME: 0.6,

    // Stamina system for paddle strokes
    STAMINA_MAX: 100,
    STAMINA_COST_PER_STROKE: 15,
    STAMINA_REGEN_RATE: 20,        // per second
    STAMINA_REGEN_DELAY: 0.4,      // seconds before regen starts after stroke
    STAMINA_EXHAUSTED_THRESHOLD: 5, // below this, strokes are disabled
    STAMINA_POWER_CURVE: 0.7,      // at 50% stamina, force = 50%^0.7 ≈ 62% (feels forgiving)

    // Brake (broadside drag)
    BRAKE_DRAG_MULTIPLIER: 4.0,    // multiplier on drag when braking
    BRAKE_ANGULAR_DRAG: 6.0,       // extra angular damping when braking

    // Collision response
    COLLISION_BOUNCE_FORCE: 10,    // elastic bounce impulse scale (increased for satisfying wall pops)
    COLLISION_SPIN_FORCE: 4,       // spin applied on impact
    COLLISION_STUN_DURATION: 0.25, // base stun duration — scales up with impact force
    COLLISION_STUN_MAX: 0.6,       // cap on stun duration regardless of impact force
    COLLISION_WALL_FORWARD_RETAIN: 0.7, // fraction of forward momentum kept on lateral wall hit

    // Forward bias after a paddle stroke: keeps some momentum for this many seconds
    PADDLE_FORWARD_BIAS_DURATION: 0.35,
    PADDLE_FORWARD_BIAS_FORCE: 36,

    // Camera dynamics
    CAMERA_BASE_OFFSET_Y: 2.5,
    CAMERA_BASE_OFFSET_Z: 5.0,
    CAMERA_VELOCITY_LAG: 0.15,     // how much camera trails behind velocity
    CAMERA_LEAN_FACTOR: 0.3,       // lean into turns
    CAMERA_LERP_SPEED: 0.08,
    CAMERA_FOV_BASE: 75,
    CAMERA_FOV_SPEED_SCALE: 8,     // FOV increase at max speed
    CAMERA_FOV_MAX: 90,
    CAMERA_FOV_LERP: 0.05,
} as const;

export const SHADERS = {
    WATER_COLOR: '#1a7b9c',
    WATER_DEEP_COLOR: '#0d4a5a',
    WATER_FOAM_COLOR: '#dff4ff',
    WATER_EDGE_COLOR: '#8be8ff',
    MOSS_COLOR: '#2d471f',
    LICHEN_COLOR: '#7a9a78',
    SLOT_ROCK_BASE: '#a35f39',
    SLOT_ROCK_SHADOW: '#4c2314',
    SLOT_ROCK_RIM: '#e0a16a',
} as const;

export const ROCK_SHADER = {
    DISPLACEMENT_SCALE: 0.025,
    CRACK_INTENSITY: 0.35,
    CRACK_SCALE: 1.5,
    WETNESS_DARKEN: 0.30,
    WEATHER_WETNESS_BOOST: 0.55,
    STRATIFICATION_STRENGTH: 0.20,
    STRATIFICATION_SCALE: 0.40,
    COLOR_VARIATION_STRENGTH: 0.25,
    WARM_COLOR: '#8f4f3d',
    COOL_COLOR: '#788088',
    MAX_NOISE_OPS: 6,
    // Segment-relative surfaces (the floor and wall read a `waterlineHeight` attribute):
    // the waterline → rim grade against the biome's wall stops (BiomePalette).
    GRADE_WATERLINE_STRENGTH: 0.45,
    /** Metres above the waterline over which the dark, saturated band fades out. */
    GRADE_WATERLINE_SPAN: 3.5,
    GRADE_SATURATION: 1.35,
    GRADE_RIM_STRENGTH: 0.4,
    /** Metres above the waterline where the rim colour starts / is full. */
    GRADE_RIM_LOW: 8,
    GRADE_RIM_HIGH: 20,
    /** The splash-zone moss band (metres above the waterline): in from LOW, out by HIGH. */
    SPLASH_MOSS_LOW: -0.2,
    SPLASH_MOSS_PEAK: 0.6,
    SPLASH_MOSS_HIGH: 2.4,
    SPLASH_MOSS_STRENGTH: 0.55,
    /** Roughness removed at full wetness on a segment-relative surface (wet rock reads glossy). */
    WET_ROUGHNESS_DROP: 0.55,
    /** The most the SWE stage can lift the wet band (metres). */
    STAGE_RISE_MAX: 3,
} as const;

export const WATER_SHADER = {
    DISPLACEMENT_STRENGTH: 1.0,
    FOAM_INTENSITY: 1.0,
    RIPPLE_SCALE: 1.0,
    FLOW_INFLUENCE: 0.7,
    CAUSTICS_BRIGHTNESS: 0.5,
    WAKE_WIDTH: 1.2,
    WAKE_LENGTH: 4.0,
    EDGE_FOAM_WIDTH: 0.32,
    /** Temporal AA (#669 A): share of the look (foam, ripples, glints) that travels on the sheet, not with it. */
    MOTION_REACTIVE: 0.5,
    /** Edge foam gain and its clumping (visual brief C.2): low-frequency noise gathers it into rafts. */
    EDGE_FOAM_DENSITY: 1.25,
    EDGE_FOAM_CLUMP_SCALE: 0.16,
    EDGE_FOAM_CLUMP_CONTRAST: 0.9,
    /**
     * Near-surface turbulence (visual brief C.1): wave amplitude and foam grow as
     * 1 / (camera height above this water vertex), full at NEAR_HEIGHT or closer,
     * fading out past NEAR_REACH_* metres of horizontal distance from the camera.
     */
    NEAR_TURB_HEIGHT: 1.4,
    NEAR_TURB_REACH_IN: 6,
    NEAR_TURB_REACH_OUT: 26,
    NEAR_TURB_AMPLITUDE: 0.6,
    NEAR_TURB_FOAM: 0.45,
    WETNESS_DARKEN: 0.25,
    WETNESS_REFLECT_BOOST: 0.3,
    // Rapids foam scrolls faster once flowSpeed pushes past this multiplier threshold
    RAPIDS_FOAM_SPEED_MULT: 1.8,
    // Canyon god-ray shaft strength (0 = off, 1 = full blinding shafts)
    GOD_RAY_STRENGTH: 0.0,
    // Sun/moon specular highlight tightness (higher = sharper glint)
    SPECULAR_SHININESS: 70.0,
    // Eddy/standing foam intensity in slow-moving water
    EDDY_FOAM_INTENSITY: 0.5,
    // Multiplier applied to displacement/foam/specular scale in glassy pond/delta water
    POND_CALM_MULTIPLIER: 0.35,
    // --- Simulated surface field (sweFlowMap: u, w, depth, div) -------------------------------
    // Shared by the GLSL and TSL hosts and by systems/water/sweSurfaceField.ts, so the CPU
    // helper and both shaders read one set of numbers.
    // Streaks follow the solver velocity once |(u,w)| clears MIN, fully by FULL (m/s).
    SWE_STREAK_MIN_SPEED: 0.08,
    SWE_STREAK_FULL_SPEED: 0.35,
    // Depth (m) over which the wet/dry contour ramps into bank foam.
    SWE_WET_BAND: 0.12,
    // Horizontal divergence (1/s) that starts / saturates hydraulic-jump foam.
    SWE_JUMP_DIV_LO: 0.15,
    SWE_JUMP_DIV_HI: 0.6,
    SWE_JUMP_FOAM_INTENSITY: 0.8,
    // Analytic chop is scaled by this inside the SWE window: SWE slope owns the large wave.
    SWE_ANALYTIC_SCALE: 0.4,
    // SWE-driven blends fade to zero over this many cells at the grid border.
    SWE_WINDOW_FEATHER_CELLS: 2.0,
    // --- Visual water field (#595 C: h, h_prev, foam, spray per fine cell) ----------------------
    // Field blends fade in over this many cells inside the window border.
    FIELD_WINDOW_FEATHER_CELLS: 24.0,
    // Scale on the field's height gradient added to the surface normal.
    FIELD_NORMAL_STRENGTH: 1.6,
    // Advected field foam as drawn (it replaces the fbm streak / eddy / bubble / jump foam).
    FIELD_FOAM_INTENSITY: 1.1,
    // The SWE bank band is kept under the field at this weight (the field's own bank foam advects off it).
    FIELD_BANK_KEEP: 0.5,
} as const;

export const FLOW_FORECAST_STATES = {
    NORMAL: 'Normal',
    HIGH_FLOW: 'HighFlow',
    FLOODED: 'Flooded',
    WASHED_OUT: 'WashedOut',
} as const;

export type FlowForecastState = typeof FLOW_FORECAST_STATES[keyof typeof FLOW_FORECAST_STATES];

// =============================================================================
// PLAYER MOVEMENT CONSTANTS (Goal 2)
// =============================================================================

export const MOVEMENT = {
    /** Grace period after leaving ground where jump still works (seconds) */
    COYOTE_TIME: 0.08,
    /** Multiplier applied to upward velocity when jump key is released early */
    JUMP_CUT_MULTIPLIER: 0.4,
    /** Lateral dodge impulse strength */
    DODGE_FORCE: 28,
    /** How long the dodge impulse lasts (seconds) */
    DODGE_DURATION: 0.25,
    /** Minimum time between dodges (seconds) */
    DODGE_COOLDOWN: 0.8,
    /** How long player is invulnerable during dodge (seconds) */
    DODGE_I_FRAMES: 0.15,
    /** Speed multiplier when sliding on steep downslope */
    SLIDE_SPEED_BOOST: 1.4,
    /** Reduced friction during slide */
    SLIDE_FRICTION: 0.02,
    /** Maximum slope angle (degrees) for slide activation */
    SLIDE_MIN_SLOPE: 35,
    /** Fraction of platform velocity transferred to the player */
    PLAYER_MOMENTUM_TRANSFER: 0.3,
} as const;

export const FLOATING_OBJECT = {
    /** Density of floating debris (kg/m³) — less than water = floats */
    DEBRIS_DENSITY: 600,
    /** Approximate volume of a debris piece (m³) */
    DEBRIS_VOLUME: 0.5,
    /** How much river current affects debris (0-1) */
    FLOW_INFLUENCE: 0.6,
    /** How much platform velocity transfers to player per frame */
    PLAYER_MOMENTUM_TRANSFER: 0.3,
    /** Max floating objects per active segment (performance budget) */
    MAX_PER_SEGMENT: 8,
    /** Drag coefficient for debris in water */
    DRAG_COEFFICIENT: 0.7,
    /** Cross-sectional area for drag (m²) */
    DRAG_AREA: 0.4,
} as const;
