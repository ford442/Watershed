/**
 * simThreadLatency.mjs — input-to-photon latency read off a `?trace=1` timeline (#661 A).
 *
 * Pure: `sim_thread_latency.mjs` records the traces, simThreadLatency.test.mjs feeds it
 * made-up ones. "Photon" is the end of the main thread's `frame` span: the frame has been
 * submitted. What follows (GPU, compositor, scan-out) is the same for both pages.
 *
 * For each frame i with an input sample (the start of its `input-hub` span), the answer is
 * the first frame whose drawn position depends on that input:
 *
 *   - the page as it is: an input is read by a step in its own frame and moves the body on
 *     the step after (SimCore orders 92 and 95), so it shows in the first frame by whose end
 *     one more `sim-step` has run;
 *   - `?simThread=`: the page counts each input it sends (`sim-thread sent`) and the newest
 *     one the drawn pose shows (`sim-thread shown`).
 */

const FRAME = 'frame';

/** The main thread's frames, oldest first: `{ start, end, input, steps, sent, shown }` (µs). */
export function framesOf(trace, fromUs = -Infinity, toUs = Infinity) {
  const main = trace.traceEvents.find((e) => e.ph === 'M' && e.name === 'thread_name' && e.args.name === 'main').tid;
  const events = trace.traceEvents.filter((e) => e.ph === 'C' || (e.ph === 'X' && e.tid === main));
  const frames = events
    .filter((e) => e.ph === 'X' && e.name === FRAME && e.ts >= fromUs && e.ts + e.dur <= toUs)
    .map((e) => ({ start: e.ts, end: e.ts + e.dur, input: null, steps: 0, sent: null, shown: null }))
    .sort((a, b) => a.start - b.start);
  const frameAt = (ts) => {
    let lo = 0;
    let hi = frames.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ts < frames[mid].start) hi = mid - 1;
      else if (ts > frames[mid].end) lo = mid + 1;
      else return frames[mid];
    }
    return null;
  };
  for (const e of events) {
    if (e.name === FRAME) continue;
    const frame = frameAt(e.ts);
    if (!frame) continue;
    if (e.name === 'input-hub') frame.input = e.ts;
    else if (e.name === 'sim-step') frame.steps += 1;
    else if (e.name === 'sim-thread sent') frame.sent = e.args.value;
    else if (e.name === 'sim-thread shown') frame.shown = e.args.value;
  }
  return frames;
}

/** Per frame, the index of the newest frame whose input its drawn position shows (−1: none yet). */
function shownFrames(frames, simThread) {
  if (simThread) {
    if (!frames.some((f) => f.sent !== null)) throw new Error('no input was sent to a sim thread in this trace');
    const frameOfSeq = new Map();
    frames.forEach((f, i) => {
      if (f.sent !== null) frameOfSeq.set(f.sent, i);
    });
    return frames.map((f) => (f.shown === null ? -1 : (frameOfSeq.get(f.shown) ?? -1)));
  }
  const frameOfStep = [];
  return frames.map((f, i) => {
    for (let s = 0; s < f.steps; s += 1) frameOfStep.push(i);
    // The last step's input is in the velocity only; the one before it has moved the body.
    return frameOfStep.length < 2 ? -1 : frameOfStep[frameOfStep.length - 2];
  });
}

/**
 * `{ frames, ms, longestFrameMs }` per input: how many frames later, and how long after its
 * sample, it was first drawn, and the longest frame it sat through (a stall in the renderer
 * delays both pages alike, so the script reports the steady frames apart). `simThread` says which page this is: under the flag the page still steps a SimCore of
 * its own for the HUD, so its steps would answer for a runner they do not move.
 */
export function inputLatencies(frames, simThread) {
  const shown = shownFrames(frames, simThread);
  const out = [];
  let at = 0;
  for (let i = 0; i < frames.length; i += 1) {
    if (frames[i].input === null) continue;
    at = Math.max(at, i);
    while (at < frames.length && shown[at] < i) at += 1;
    if (at === frames.length) break;
    let longest = 0;
    for (let f = i; f <= at; f += 1) longest = Math.max(longest, frames[f].end - frames[f].start);
    out.push({ frames: at - i, ms: (frames[at].end - frames[i].input) / 1000, longestFrameMs: longest / 1000 });
  }
  return out;
}
