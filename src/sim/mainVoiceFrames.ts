/**
 * mainVoiceFrames.ts — the river voice's frames on a clocked run (#660 C, #671).
 *
 * The sim worker feeds the voice elsewhere (simWorkerCore.ts). A clocked run (the league's, a
 * race) steps its water on the main thread, so the frame is built here, after the step, and posted
 * to the audio thread as the worker's is. Lazy (linkVoiceToSim.ts): fetched by the run that needs it.
 */
import { setVoiceStepTap, type VoiceStepTap } from '../systems/audio/riverVoice/voiceListener';
import { ROUTING_NOMINAL_DISCHARGE } from '../systems/water/riverRouter';
import type { SweSim, SweStepInput } from '../systems/water/sweSim';
import { computeVoiceFrame, createVoiceFrame, type VoiceFrameListener } from './riverVoiceFrame';

/** Feed the voice from this thread's steps. Returns the unlink. */
export function linkVoiceToMainThread(connectFrames: (port: MessagePort) => void): () => void {
  const { port1, port2 } = new MessageChannel();
  connectFrames(port2);
  const frame = createVoiceFrame();
  /** This step's splashes, (cell, η) pairs, as the worker's STEP carries them. */
  const surface: number[] = [];
  const tap: VoiceStepTap<SweSim, SweStepInput, VoiceFrameListener> = {
    splash: (index, amount) => void surface.push(index, amount),
    stepped(grid, { dt, originX, originZ, H, g }, listener, discharge) {
      if (listener) {
        const { h, u, w, b, width, height, dx } = grid;
        computeVoiceFrame(frame, { h, u, w, b, width, height, dx, originX, originZ, H, g }, listener, {
          dt,
          discharge: discharge ?? ROUTING_NOMINAL_DISCHARGE,
          dischargeRef: ROUTING_NOMINAL_DISCHARGE,
          surface,
        });
        port1.postMessage(frame);
      }
      surface.length = 0;
    },
  };
  setVoiceStepTap(tap);
  return () => {
    setVoiceStepTap(null);
    port1.close();
  };
}
