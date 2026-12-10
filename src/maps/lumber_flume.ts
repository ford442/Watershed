/**
 * lumber_flume.ts
 *
 * Authored forest → elevated flume → gap jump map.
 * Segments 0–15 are in `lumber_flume.json`; segment 15 (Meander Handoff) is the finish
 * (`journeyComplete`, as glacial's Melt-out and hydro's Delta Handoff are). Continuation into
 * `meander_to_waterfall.json` is MapRegistry continuation wiring: a campaign carries on there,
 * a lumber run ends. Without the flag a lumber run never finished — it carried on into the
 * meander and its gorge, where every pilot died around segment 37 (#617 B).
 */

/** First segment index of the lumber flume map. */
export const LUMBER_FLUME_START_INDEX = 0;

/** Segment count of the authored lumber flume sequence before meander handoff. */
export const LUMBER_FLUME_SEGMENT_COUNT = 16;

/** Gap / launch set-piece segment index (open-floor waterfall + launch shelf). */
export const LUMBER_FLUME_GAP_SEGMENT_INDEX = 10;

/** Splash landing pool immediately after the gap. */
export const LUMBER_FLUME_LANDING_SEGMENT_INDEX = 11;

/**
 * Procedural fallback once lumber flume + meander authored segments are exhausted.
 * Reuses the meander post-reach table.
 */
export { MEANDER_FALLBACK_PROGRESSION as LUMBER_FLUME_FALLBACK_PROGRESSION } from './meander_to_waterfall';
