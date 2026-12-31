/**
 * GhostRecorder.ts — 10 Hz ring-buffer recording for best-run ghost replay.
 *
 * Each sample is the pose plus the InputHub's ghost latch for that window
 * (codec v4): the hub folds every frame between samples, so a jump tap
 * shorter than the 100 ms sample interval still lands in the track. The latch
 * is copied into the ring buffer by value — never pushed by reference.
 */

import {
  encodeGhostBuffer,
  encodeGhostToBase64,
  GHOST_FLOATS_PER_SAMPLE,
  GHOST_POSE_FLOATS,
  GHOST_SAMPLE_HZ,
  GHOST_SAMPLE_INTERVAL,
  type GhostSample,
  type RunSplitEntry,
} from './ghostCodec';
import { setRunGhostData, updatePBGhost } from '../persistence/PersistenceSystem';
import { inputHub } from '../../input/InputHub';
import { createInputFrame, encodeInputFrame, GHOST_BUTTON_MASK } from '../../input/InputFrame';
import { defineRunState } from '../../sim/core/runScope';
import { getExpeditionView } from '../expedition/expeditionRun';

export { GHOST_SAMPLE_HZ, GHOST_SAMPLE_INTERVAL };
export const GHOST_MAX_SAMPLES = 3000; // ~5 minutes at 10 Hz

const ghostRec = defineRunState('ghost-recorder', () => ({
  buffer: new Float32Array(GHOST_MAX_SAMPLES * GHOST_FLOATS_PER_SAMPLE),
  /** The edge channel (codec v7), one per sample; all zero for a vehicle with no edge. */
  edges: new Float32Array(GHOST_MAX_SAMPLES),
  writeIndex: 0,
  sampleAccum: 0,
  recording: false,
}));
/** Recorder-owned copy target for the hub latch; the hub's own frame is never stored. */
// run-state: scratch — the latch copy target, written before every read
const latched = createInputFrame();

export function startGhostRecording(): void {
  const rec = ghostRec();
  rec.writeIndex = 0;
  rec.sampleAccum = 0;
  rec.recording = true;
  // Drop whatever the hub folded before the run (menu, countdown).
  inputHub.resetGhostLatch();
}

export function stopGhostRecording(): void {
  const rec = ghostRec();
  rec.recording = false;
}

export function resetGhostRecording(): void {
  const rec = ghostRec();
  stopGhostRecording();
  rec.writeIndex = 0;
  rec.sampleAccum = 0;
}

export function isGhostRecording(): boolean {
  const rec = ghostRec();
  return rec.recording;
}

/** A run is being timed, or has gone on past what the buffer holds (an expedition's does). */
export function isRunUnderway(): boolean {
  const rec = ghostRec();
  return rec.recording || rec.writeIndex >= GHOST_MAX_SAMPLES;
}

export function getGhostSampleCount(): number {
  const rec = ghostRec();
  return rec.writeIndex;
}

/**
 * Elapsed run time, in ms, derived from the sample clock — the same clock
 * driving playback (getGhostDurationSec). Accurate to one sample interval
 * (100 ms at 10 Hz); recording freezes on wipeout/pause (see
 * the `score` system's tickGhostRecording gate), so this is stable once a
 * run ends without needing a separate wall-clock timer.
 */
export function getGhostElapsedMs(): number {
  const rec = ghostRec();
  return Math.round(rec.writeIndex * (1000 / GHOST_SAMPLE_HZ));
}

/** Base64 payload of the buffer recorded so far, without touching persistence. */
export function getCurrentGhostPayload(): string | null {
  const rec = ghostRec();
  if (rec.writeIndex <= 0) return null;
  return encodeGhostToBase64(encodeGhostBuffer(rec.buffer, rec.writeIndex, rec.edges));
}

function writeSample(sample: GhostSample): void {
  const rec = ghostRec();
  if (rec.writeIndex >= GHOST_MAX_SAMPLES) return;

  const offset = rec.writeIndex * GHOST_FLOATS_PER_SAMPLE;
  rec.buffer[offset] = sample.px;
  rec.buffer[offset + 1] = sample.py;
  rec.buffer[offset + 2] = sample.pz;
  rec.buffer[offset + 3] = sample.qx;
  rec.buffer[offset + 4] = sample.qy;
  rec.buffer[offset + 5] = sample.qz;
  rec.buffer[offset + 6] = sample.qw;
  rec.edges[rec.writeIndex] = sample.edge ?? 0;
  // First sample of a frame takes the window; any catch-up samples after it
  // in the same frame get an empty one.
  inputHub.consumeGhostLatch(latched);
  encodeInputFrame(latched, rec.buffer, offset + GHOST_POSE_FLOATS, GHOST_BUTTON_MASK);
  rec.writeIndex += 1;
}

/** Call from useFrame — never from Zustand subscribers. */
export function tickGhostRecording(delta: number, sample: GhostSample): void {
  const rec = ghostRec();
  if (!rec.recording || delta <= 0) return;

  rec.sampleAccum += delta;
  while (rec.sampleAccum >= GHOST_SAMPLE_INTERVAL) {
    rec.sampleAccum -= GHOST_SAMPLE_INTERVAL;
    writeSample(sample);
    if (rec.writeIndex >= GHOST_MAX_SAMPLES) {
      rec.recording = false;
      break;
    }
  }
}

/** Delta-encode the current buffer and persist as base64 on the run key.
 * @param runKey Persistence key for this map + seed.
 * @param runTimeMs Completion time in ms; when provided, only persists if this beats the existing PB.
 *                  Omit (or pass undefined) to always persist (legacy behaviour).
 * @param splits Checkpoint splits for this run. Only used (and only replaces the
 *               stored PB splits) when `runTimeMs` is provided and beats the PB.
 * @returns Whether the ghost was written — always true for the legacy (no
 *          runTimeMs) path, and only true when `runTimeMs` beat the PB otherwise.
 */
export function persistGhostRecording(
  runKey: string,
  runTimeMs?: number,
  splits?: RunSplitEntry[],
  fairness?: { launchHour?: number | undefined; hydroEventHash?: string | undefined },
): boolean {
  const rec = ghostRec();
  if (rec.writeIndex <= 0) return false;
  // Two runs of one expedition part at the first fork: its ghost would race a river that is not there.
  if (getExpeditionView().seed !== null) return false;

  const encoded = encodeGhostBuffer(rec.buffer, rec.writeIndex, rec.edges);
  const payload = encodeGhostToBase64(encoded);

  if (runTimeMs !== undefined) {
    return updatePBGhost(runKey, runTimeMs, payload, splits, fairness);
  }
  setRunGhostData(runKey, payload);
  return true;
}
