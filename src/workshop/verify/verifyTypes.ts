/**
 * verifyTypes.ts — what Verify river sends back (#611 B): the headless novice's
 * run over the edited level, cut down to what the timeline marks. The worker
 * (verifyRiver.worker.ts) builds it from a `RunReport`; the page never loads
 * the harness itself.
 */

export type VerifyStop = 'finished' | 'gave-up' | 'stalled' | 'maxFrames';

/** Segment index, path t (0–1), metres off the centreline, metres above it (runReport's `RiverPoint`). */
export type RiverPoint = [segment: number, t: number, lateral: number, rise: number];

export interface VerifyTrace {
  /** One line per attempt. */
  legs: RiverPoint[][];
  /** Where each of `deaths` happened, in order. */
  deaths: RiverPoint[];
  end: RiverPoint;
}

export interface VerifyResult {
  finished: boolean;
  stop: VerifyStop;
  /** Run clock at the finish, s (deaths and respawns included); null when not finished. */
  timeSec: number | null;
  /** The segment index whose finish the novice reached. */
  finishSegment: number | null;
  furthestSegment: number;
  deaths: Array<{ segmentIndex: number; cause: string; tSec: number }>;
  /** Deaths per segment index (string keys: JSON). */
  deathsBySegment: Record<string, number>;
  /** The line the novice took, and where it fell and stopped (drawn in the viewport). */
  trace: VerifyTrace;
  hazards: { activated: number; hits: number; survived: number };
  /** The river's taught beats, when it has `lessons[]`: passed, of all, and passed over after retries. */
  lessons?: { done: number; total: number; skipped: number };
  /** Sim frames stepped, and the wall time they took. */
  steps: number;
  wallMs: number;
}

/** Page → worker. */
export interface VerifyRequest {
  type: 'verify';
  level: unknown;
  /** Where public/ serves the shipped WASM pair (the page resolves it; a worker has no document base). */
  assets: { glue: string; wasm: string };
}

/** Worker → page. */
export type VerifyReply = { type: 'result'; result: VerifyResult } | { type: 'error'; error: string };
