/**
 * expeditionTables — the rules an expedition's river is drawn from (#684 A).
 *
 * Everything a designer turns is in this file, as data: how hard a depth is, which biomes it
 * visits, what kinds of channel a fork offers, which beats each kind strings together, and what a
 * beat's segments look like when it is easy and when it is hard. `channelPlan.ts` draws a channel
 * from these tables and `generateReach.ts` writes it out as a level; neither holds a number of
 * its own.
 *
 * **Changing anything here is a new river for every seed.** So the version is part of a seed's
 * identity (the run key, the run record's map revision): bump `EXPEDITION_VERSION` (expeditionVersion.ts) in the
 * same change. `generateReach.test.ts` holds a digest of the rivers this version draws and fails
 * when they move under an unchanged version, so an old seed never changes silently.
 *
 * After a change, run the sweep that proves the river can be finished:
 * `pnpm campaign --expedition --seeds 200` (docs/reference/EXPEDITION.md, BALANCE.md).
 */
import type { BiomeId } from '../../configs/biomes';
import type { HazardKind } from '../hazards/hazardTypes';
import type { FlowForecastState } from '../map/flowForecast';
import type { WeatherType } from '../../constants/weather';
import type { VehicleKind } from '../../vehicles/vehicleKind';

export { EXPEDITION_VERSION } from './expeditionVersion';

/** The launch reach is depth 1; every fork taken adds one. */
export const FIRST_DEPTH = 1;

/** A reach's length, in segments (a segment is about 105 m of river). */
export const REACH_SEGMENTS = { min: 8, max: 12 } as const;

/**
 * The one difficulty number of a depth: `start` at the launch, half of the way to `limit` after
 * `halfway` more reaches, never past `limit`. Slope, width, flow, rock density, hazards and cold
 * all read it.
 */
export const DIFFICULTY = { start: 0.12, limit: 1, halfway: 9 } as const;

/**
 * The biomes of the campaign, source to delta, one stage per depth; past the delta they start over
 * at whatever the depth's difficulty has become. `home` is the stage's own; `away` is what a
 * channel that leaves it runs through. The two approach segments under a fork are always `home`.
 */
export const BIOME_STAGES: ReadonlyArray<{ home: BiomeId; away: BiomeId }> = [
  { home: 'glacialMelt', away: 'glacier' },
  { home: 'lumberFlume', away: 'canyonSummer' },
  { home: 'canyonSummer', away: 'canyonAutumn' },
  { home: 'slotCanyon', away: 'canyonAutumn' },
  { home: 'hydroDam', away: 'slotCanyon' },
  { home: 'delta', away: 'canyonAutumn' },
];

/** `[at difficulty 0, at difficulty 1]`: a value the depth's difficulty walks between. */
export type Span = readonly [easy: number, hard: number];

/** What one segment of a beat looks like. Every number is drawn at the channel's difficulty, ± `JITTER` of itself. */
export interface SegmentRule {
  type: 'normal' | 'waterfall' | 'splash' | 'pond' | 'rapids';
  /** Canyon width, m. */
  width: Span;
  /** Channel width, m. */
  waterWidth: Span;
  meander: Span;
  /** Drop per metre of river (`LevelSegment.grade`): 0.02 is still water, 0.5 thirty degrees down. A fall has its own. */
  slope: Span;
  flow: Span;
  /** Boulders in the channel (`decorations.rocks`). */
  rocks: Span;
  /** Camera shake, 0–1. */
  shake?: Span;
  /** Forward carry over a fall's lip. */
  carry?: number;
  gravity?: number;
}

/** The vertical band a body may be in, m under and over the segment's centreline (`safeZone`). */
export const SAFE_BAND = { under: 20, over: 150 } as const;

/** A drawn value lands within this share of the rule's. */
export const JITTER = 0.12;

export type BeatId = 'approach' | 'chute' | 'fall' | 'recovery' | 'narrows' | 'braid' | 'pool';

/**
 * Biomes that are only ever a squeeze. The slot canyon is built 24 m across whatever a level says
 * (`TRACK_BIOMES.slotCanyon.canyonWidth`), so a pool or a fall's basin does not fit in it: such a
 * beat is out of the slot, in `opensTo`. What is left in it gets water nearly wall to wall
 * (`water`, m, at least): at the 8 m of the campaign's slot a raft turns over on the ledges.
 */
export const SQUEEZE: Readonly<Partial<Record<BiomeId, { beats: ReadonlySet<BeatId>; opensTo: BiomeId; width: number; water: number }>>> = {
  slotCanyon: { beats: new Set<BeatId>(['narrows', 'chute']), opensTo: 'canyonAutumn', width: 24, water: 14 },
};

/**
 * The beats a reach is made of, in the words of the river: a gentle way in, a drop, still water to
 * recover in, a squeeze, a braided shallow, and the wide pool the next fork stands in.
 */
export const BEATS: Readonly<Record<BeatId, readonly SegmentRule[]>> = {
  // Under both channels of a fork alike, so it says nothing about which was taken.
  approach: [
    { type: 'normal', width: [40, 36], waterWidth: [18, 15], meander: [0.15, 0.2], slope: [0.05, 0.07], flow: [0.9, 1.05], rocks: [1, 2] },
    { type: 'normal', width: [36, 32], waterWidth: [15, 12], meander: [0.2, 0.3], slope: [0.08, 0.13], flow: [1, 1.2], rocks: [2, 3] },
  ],
  chute: [
    { type: 'normal', width: [30, 25], waterWidth: [11, 8], meander: [0.3, 0.4], slope: [0.2, 0.38], flow: [1.3, 2], rocks: [2, 5], shake: [0.04, 0.12] },
    { type: 'normal', width: [28, 24], waterWidth: [10, 7], meander: [0.15, 0.25], slope: [0.28, 0.55], flow: [1.5, 2.4], rocks: [3, 7], shake: [0.06, 0.16] },
  ],
  fall: [
    { type: 'normal', width: [30, 27], waterWidth: [11, 9], meander: [0.2, 0.2], slope: [0.12, 0.2], flow: [1.3, 1.9], rocks: [2, 4], shake: [0.05, 0.12] },
    {
      type: 'waterfall', width: [32, 28], waterWidth: [11, 8], meander: [0, 0], slope: [1, 1], flow: [1.5, 2.1], rocks: [0, 0],
      shake: [0.3, 0.45], carry: 0.14, gravity: 1.3,
    },
    { type: 'splash', width: [52, 44], waterWidth: [24, 18], meander: [0.15, 0.2], slope: [0.05, 0.08], flow: [1, 1.3], rocks: [1, 3], shake: [0.05, 0.1] },
  ],
  recovery: [
    { type: 'pond', width: [48, 42], waterWidth: [24, 20], meander: [0.3, 0.4], slope: [0.025, 0.035], flow: [0.6, 0.8], rocks: [0, 1] },
  ],
  narrows: [
    { type: 'normal', width: [27, 23], waterWidth: [9, 7], meander: [0.45, 0.6], slope: [0.12, 0.26], flow: [1.4, 2.1], rocks: [2, 4], shake: [0.02, 0.08] },
    { type: 'normal', width: [26, 22], waterWidth: [8.5, 7], meander: [0.35, 0.45], slope: [0.15, 0.32], flow: [1.5, 2.3], rocks: [2, 5], shake: [0.03, 0.1] },
  ],
  braid: [
    { type: 'rapids', width: [44, 38], waterWidth: [20, 16], meander: [0.7, 1.1], slope: [0.07, 0.15], flow: [1.1, 1.5], rocks: [6, 16], shake: [0.02, 0.08] },
    { type: 'rapids', width: [42, 36], waterWidth: [18, 14], meander: [0.8, 1.2], slope: [0.09, 0.18], flow: [1.15, 1.6], rocks: [8, 20], shake: [0.03, 0.09] },
  ],
  pool: [
    { type: 'pond', width: [62, 58], waterWidth: [34, 30], meander: [0.1, 0.1], slope: [0.025, 0.03], flow: [0.7, 0.8], rocks: [0, 0] },
    { type: 'pond', width: [66, 62], waterWidth: [38, 34], meander: [0, 0], slope: [0.02, 0.02], flow: [0.75, 0.85], rocks: [0, 0] },
  ],
};

/** Beats that are still water: a run's checkpoints, and where a cache can lie. */
export const STILL_BEATS: ReadonlySet<BeatId> = new Set(['recovery', 'pool']);

/** A body beat of a score, and how many of its segments are played (a fall is always whole). */
export type ScoreBeat = readonly [beat: Exclude<BeatId, 'approach' | 'pool'>, segments: number];

export type ChannelCharacter = 'steep' | 'long' | 'cold' | 'rocky' | 'narrow';

export interface CharacterRule {
  /**
   * The reach's body, between the approach (2 segments) and the pool (2): one of these is drawn.
   * Still water never lies more than four segments past the last, so a wipeout always wakes at a
   * checkpoint the river still holds (`checkpointTable.ts`, `RESPAWN_MAX_SEGMENTS_BEHIND`).
   */
  scores: ReadonlyArray<readonly ScoreBeat[]>;
  /** Added to the depth's difficulty. */
  risk: number;
  /** Multipliers on the beats' slope and width. */
  slope: number;
  width: number;
  /** Which of the stage's biomes it runs through; `ice` leaves the stage for the glacier. */
  biome: 'home' | 'away' | 'ice';
  /** Hazards it can carry, likeliest first. */
  hazards: readonly HazardKind[];
  /** Added to the chance of a hazard, and to the chance of a cache. */
  hazard: number;
  cache: number;
  /** Relative weight of each forecast at difficulty 0 and 1. */
  forecast: Readonly<Partial<Record<FlowForecastState, Span>>>;
}

/** What a fork's channels can be. Two different ones stand at every fork. */
export const CHARACTERS: Readonly<Record<ChannelCharacter, CharacterRule>> = {
  // Short and downhill, under a dam that lets go: time in hand, for the risk.
  steep: {
    scores: [
      [['fall', 3], ['recovery', 1]],
      [['chute', 2], ['recovery', 1], ['chute', 1]],
      [['chute', 2], ['narrows', 1], ['recovery', 1]],
    ],
    risk: 0.08, slope: 1.12, width: 0.96, biome: 'home',
    hazards: ['damRelease', 'flashFlood'], hazard: 0.3, cache: -0.15,
    forecast: { Normal: [1, 0.4], HighFlow: [0.6, 1], Flooded: [0, 0.3] },
  },
  // The way round: nothing in it is hard, and all of it takes time.
  long: {
    scores: [
      [['braid', 1], ['narrows', 1], ['recovery', 1], ['braid', 2], ['narrows', 1], ['recovery', 1], ['braid', 1]],
      [['braid', 2], ['recovery', 1], ['narrows', 2], ['braid', 1], ['recovery', 1], ['narrows', 1]],
    ],
    risk: -0.08, slope: 0.85, width: 1.05, biome: 'away',
    hazards: ['logJam', 'flashFlood'], hazard: -0.1, cache: 0.2,
    forecast: { Normal: [1, 0.8], HighFlow: [0.2, 0.6] },
  },
  // Through the ice, wherever the stage is: it costs warmth.
  cold: {
    scores: [
      [['narrows', 2], ['recovery', 1], ['chute', 1], ['braid', 1], ['recovery', 1]],
      [['chute', 1], ['narrows', 1], ['recovery', 1], ['narrows', 2], ['recovery', 1]],
      [['braid', 1], ['narrows', 2], ['recovery', 1], ['chute', 2]],
    ],
    risk: 0, slope: 0.95, width: 1, biome: 'ice',
    hazards: ['iceBridge'], hazard: 0.15, cache: 0.25,
    forecast: { Normal: [1, 0.8], HighFlow: [0.2, 0.5] },
  },
  // Shallow and full of boulders: slow in a boat, and it floods.
  rocky: {
    scores: [
      [['braid', 2], ['recovery', 1], ['braid', 2], ['narrows', 1]],
      [['braid', 1], ['chute', 1], ['recovery', 1], ['braid', 2]],
    ],
    risk: 0.02, slope: 1, width: 1.05, biome: 'away',
    hazards: ['flashFlood', 'logJam'], hazard: 0.1, cache: 0.05,
    forecast: { Normal: [1, 0.5], HighFlow: [0.4, 0.8], Flooded: [0.1, 0.4] },
  },
  // Walls close in and the water stacks up: quick, and nowhere to stop.
  narrow: {
    scores: [
      [['narrows', 2], ['recovery', 1], ['narrows', 2]],
      [['narrows', 2], ['chute', 1], ['recovery', 1], ['narrows', 1]],
      [['fall', 3], ['recovery', 1], ['narrows', 1]],
    ],
    risk: 0.05, slope: 1.05, width: 0.94, biome: 'home',
    hazards: ['logJam', 'damRelease'], hazard: 0.05, cache: 0,
    forecast: { Normal: [1, 0.6], HighFlow: [0.4, 0.9], Flooded: [0, 0.15] },
  },
};

/** The launch reach has no fork above it: this is what every expedition starts on. */
export const LAUNCH_CHARACTER: ChannelCharacter = 'long';

/** Chance of one hazard, and of a second, at difficulty 0 and 1 (a character adds its own). None on the launch reach. */
export const HAZARD_CHANCE: readonly [first: Span, second: Span] = [[0.15, 0.85], [0, 0.45]];

export interface HazardRule {
  /** Beats it can stand on. */
  beats: ReadonlySet<BeatId>;
  /** Seconds of warning, and of danger. */
  telegraph: Span;
  active: Span;
  radius: number;
  armDistance: number;
  distance: number;
  wetness: Span;
  chill: Span;
  /** Water it sends down (m³/s) and the stage that raises, m. */
  release?: { discharge: Span; stage: Span; ramp: number };
  /** `load`: how long the span holds under the player, s. */
  holds?: Span;
  debris?: { count: Span; speed: Span; size: number; spread: number };
}

/** The campaign's four hazards (their shape is its maps'), scaled by difficulty: less warning, more water. */
export const HAZARD_RULES: Readonly<Record<HazardKind, HazardRule>> = {
  logJam: {
    beats: new Set<BeatId>(['narrows', 'braid', 'chute']), telegraph: [6, 4], active: [12, 14], radius: 60, armDistance: 220, distance: 110,
    wetness: [0.3, 0.55], chill: [0.1, 0.2], release: { discharge: [15, 30], stage: [0.4, 0.6], ramp: 3 },
    debris: { count: [6, 12], speed: [9, 13], size: 1.3, spread: 3.4 },
  },
  iceBridge: {
    beats: new Set<BeatId>(['narrows', 'braid', 'chute']), telegraph: [6, 4], active: [10, 10], radius: 45, armDistance: 260, distance: 125,
    wetness: [0.35, 0.6], chill: [0.25, 0.45], holds: [2.4, 1.4],
    debris: { count: [6, 12], speed: [5, 8], size: 2, spread: 3.4 },
  },
  damRelease: {
    beats: new Set<BeatId>(['recovery', 'chute', 'narrows']), telegraph: [9, 6], active: [12, 14], radius: 60, armDistance: 220, distance: 150,
    wetness: [0.6, 0.9], chill: [0.2, 0.35], release: { discharge: [35, 65], stage: [0.7, 1], ramp: 2.5 },
  },
  flashFlood: {
    beats: new Set<BeatId>(['braid', 'recovery', 'narrows']), telegraph: [8, 5], active: [14, 16], radius: 55, armDistance: 240, distance: 140,
    wetness: [0.5, 0.8], chill: [0.15, 0.25], release: { discharge: [40, 70], stage: [0.7, 1], ramp: 1.5 },
  },
};

/** Segments kept clear of a hazard's anchor: the approach, the pool, and between two hazards. */
export const HAZARD_GAP = 3;

/** Chance a channel holds a cache (a character adds its own). */
export const CACHE_CHANCE: Span = [0.4, 0.3];

/** Ambient temperature of a cold channel's segments (0–1; under 0.5 is cold), and what a depth takes off any other. */
export const COLD = { ice: [0.4, 0.26] as Span, deeper: [0, 0.14] as Span } as const;

/** Ground slip (0–1) by biome, at difficulty 0 and 1; a biome not named has none. */
export const SLIP: Readonly<Partial<Record<BiomeId, Span>>> = {
  glacialMelt: [0.4, 0.85],
  glacier: [0.45, 0.9],
  lumberFlume: [0, 0.2],
  slotCanyon: [0, 0.15],
};

/** The current's cap where the biome's own would stall a reach (the delta is drawn for a slow finale). */
export const FLOW_CAP: Readonly<Partial<Record<BiomeId, number>>> = { delta: 0.7 };

/** Trees on the banks of one segment, by biome. */
export const TREES: Readonly<Partial<Record<BiomeId, number>>> = {
  lumberFlume: 10,
  canyonSummer: 8,
  canyonAutumn: 8,
  delta: 4,
  hydroDam: 1,
};

/**
 * A seed's day: the launch hour, the air (°C) and the snowpack (0–1) its melt runs on, and its
 * weather (relative weights, and how hard it comes down). One weather for the whole run: a river
 * with no end has no fractions for a script to be written in.
 */
export const LAUNCH = {
  hours: { min: 6, max: 18 },
  // The river is snowmelt: under about 6 °C there is none, and it stands still for the whole run.
  temperature: [8, 16],
  snowpack: [0.5, 0.9],
  weather: { clear: 6, rain: 3, fog: 1 } satisfies Partial<Record<WeatherType, number>>,
  intensity: [0.3, 0.75],
} as const;

/**
 * The fork: where on the pool's last segment the two gates stand (path fraction). Crossing that
 * line takes the channel on the vehicle's side of the centreline.
 */
export const FORK = { t: 0.86 } as const;

/**
 * What a run spends: warmth (0–1) and time (s). They are the only two things that end it. Both
 * carry over a fork, as do wetness, stamina and the caches picked up.
 */
export const RESERVES = {
  warmth: {
    /** Core temperature (survival, 0–1) under which the player loses warmth. */
    comfort: 0.6,
    /** Warmth lost per second at a core temperature of 0. A slower boat is out in it longer and dressed for it. */
    drain: { runner: 0.007, raft: 0.0025, kayak: 0.004 } satisfies Record<VehicleKind, number>,
    /** Given back at each fork's pool, and by a cache. */
    pool: 0.3,
    cache: 0.25,
    wipeout: 0.2,
  },
  time: {
    /**
     * On the clock at the launch, over and above the first reach's own allowance: about 350 m of
     * river for each. A slower boat's luck, good or bad, is so many metres too, and more seconds.
     */
    spare: { runner: 45, raft: 120, kayak: 75 } satisfies Record<VehicleKind, number>,
    /**
     * A reach's allowance is its length at this pace (m/s), at difficulty 0 and 1. The novice's own
     * (runner about 8, kayak 4.6, raft 2.9) is inside each: ahead of the clock early, behind it deep.
     */
    pace: { runner: [6, 11], raft: [2, 3.7], kayak: [3.5, 6.3] } satisfies Record<VehicleKind, Span>,
    wipeout: 15,
  },
} as const;
