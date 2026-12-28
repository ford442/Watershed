import { describe, expect, it } from 'vitest';
import { framesOf, inputLatencies } from './simThreadLatency.mjs';

const FRAME_US = 16_000;
const HEADER = { name: 'thread_name', ph: 'M', pid: 1, tid: 1, args: { name: 'main' } };
const span = (name, ts, dur, tid = 1) => ({ name, ph: 'X', ts, dur, pid: 1, tid });
const counter = (name, ts, value) => ({ name, ph: 'C', ts, pid: 1, tid: 0, args: { value } });

/** `n` frames of 5 ms, 16 ms apart, the input read 1 ms in; `more(i, start)` adds each one's events. */
function trace(n, more) {
  const events = [HEADER];
  for (let i = 0; i < n; i += 1) {
    const start = i * FRAME_US;
    events.push(span('frame', start, 5000), span('input-hub', start + 1000, 10), ...more(i, start));
  }
  return { traceEvents: events };
}

describe('simThreadLatency', () => {
  it("reads one frame off a page that steps once a frame: today's", () => {
    const frames = framesOf(trace(6, (_, start) => [span('sim-step', start + 2000, 500)]));
    const latency = inputLatencies(frames, false);
    // The last frame's input is never shown.
    expect(latency).toHaveLength(5);
    // Input at 1 ms of frame i, on screen at 5 ms of frame i + 1.
    expect(latency.every((l) => l.frames === 1 && l.ms === 20)).toBe(true);
  });

  it('shows an input in its own frame when a second step runs there', () => {
    const frames = framesOf(trace(3, (_, start) => [span('sim-step', start + 2000, 500), span('sim-step', start + 2600, 500)]));
    expect(inputLatencies(frames, false).map((l) => l.frames)).toEqual([0, 0, 0]);
  });

  it('waits out the frames that step nothing (a display faster than the sim)', () => {
    const frames = framesOf(trace(8, (i, start) => (i % 2 === 1 ? [span('sim-step', start + 2000, 500)] : [])));
    // Read by the step of frame 1, moved by the step of frame 3.
    expect(inputLatencies(frames, false).slice(0, 3).map((l) => l.frames)).toEqual([3, 2, 3]);
  });

  it("goes by the counters under the flag, not by the page's own steps", () => {
    const frames = framesOf(
      trace(8, (i, start) => [
        span('sim-step', start + 2000, 500),
        counter('sim-thread sent', start + 1500, i + 1),
        counter('sim-thread shown', start + 1600, Math.max(0, i - 1)),
      ]),
    );
    const latency = inputLatencies(frames, true);
    expect(latency.map((l) => l.frames)).toEqual([2, 2, 2, 2, 2, 2]);
  });

  it('carries the longest frame an input sat through', () => {
    const t = trace(4, (_, start) => [span('sim-step', start + 2000, 500)]);
    t.traceEvents.find((e) => e.name === 'frame' && e.ts === 2 * FRAME_US).dur = 15_000;
    expect(inputLatencies(framesOf(t), false).map((l) => l.longestFrameMs)).toEqual([5, 15, 15]);
  });

  it('refuses a trace in which the sim thread never ran', () => {
    const frames = framesOf(trace(3, (_, start) => [span('sim-step', start + 2000, 500)]));
    expect(() => inputLatencies(frames, true)).toThrow(/no input was sent/);
  });

  it("leaves out other threads' spans and frames outside the window", () => {
    const events = trace(6, (_, start) => [span('sim-step', start + 2000, 500), span('sim-step', start + 2000, 500, 9)]);
    const frames = framesOf(events, FRAME_US, 4 * FRAME_US);
    expect(frames).toHaveLength(3);
    expect(frames.every((f) => f.steps === 1)).toBe(true);
  });
});
