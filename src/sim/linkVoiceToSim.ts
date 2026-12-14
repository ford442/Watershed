/**
 * linkVoiceToSim — hand the sim worker and the river voice's AudioWorklet the
 * two ends of a MessageChannel, so each step's VoiceFrame goes from the worker
 * that stepped the field straight to the audio thread (riverVoiceFrame.ts →
 * worklets/riverVoice.worklet.ts) with no main-thread hop. A MessagePort, not a
 * SharedArrayBuffer: production sends no COOP/COEP.
 *
 * Only on the `wasm-worker` backend, and only once the sim worker is READY; on
 * any other backend (`?simWorker=0`, `?swe=wgsl`) or a failed handshake the
 * voice gets no frames and stays silent.
 */
import { resolveSweSimBackendDecision } from '../systems/water/sweBackend';
import { getSimWorkerProxy } from './createSimWorkerProxy';

/** Link once the worker is up; `connectFrames` hands the audio thread its end. Returns the unlink. */
export function linkVoiceToSim(connectFrames: (port: MessagePort) => void): () => void {
  if (typeof MessageChannel === 'undefined') return () => {};
  if (resolveSweSimBackendDecision().backend !== 'wasm-worker') return () => {};
  let cancelled = false;
  let linked: { disconnectVoice(): void } | null = null;
  getSimWorkerProxy().then(
    (sim) => {
      if (cancelled || sim.failed) return;
      const channel = new MessageChannel();
      sim.connectVoice(channel.port1);
      connectFrames(channel.port2);
      linked = sim;
    },
    () => {
      /* failed handshake: the SWE backend reports it; the voice stays silent */
    },
  );
  return () => {
    cancelled = true;
    linked?.disconnectVoice();
    linked = null;
  };
}
