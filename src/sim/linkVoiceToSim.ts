/**
 * linkVoiceToSim — hand the sim worker and the river voice's AudioWorklet the
 * two ends of a MessageChannel, so each step's VoiceFrame goes from the worker
 * that stepped the field straight to the audio thread (riverVoiceFrame.ts →
 * worklets/riverVoice.worklet.ts) with no main-thread hop. A MessagePort, not a
 * SharedArrayBuffer: production sends no COOP/COEP.
 *
 * Only on the `wasm-worker` backend, and only once the sim worker is READY; on
 * any other backend (`?simWorker=0`, `?swe=wgsl`) or a failed handshake the
 * voice gets no frames and stays silent. A league run (#660) steps its water on
 * the main thread and feeds the voice from there (mainVoiceFrames.ts).
 */
import { LEAGUE_URL } from '../config/league';
import { resolveSweSimBackendDecision } from '../systems/water/sweBackend';
import { getSimWorkerProxy } from './createSimWorkerProxy';

/** Link once the worker is up; `connectFrames` hands the audio thread its end. Returns the unlink. */
export function linkVoiceToSim(connectFrames: (port: MessagePort) => void): () => void {
  if (typeof MessageChannel === 'undefined') return () => {};
  const { backend, reason } = resolveSweSimBackendDecision();
  let cancelled = false;
  if (LEAGUE_URL !== '' && reason === 'league-run') {
    let unlink = () => {};
    import('./mainVoiceFrames').then(
      ({ linkVoiceToMainThread }) => {
        if (!cancelled) unlink = linkVoiceToMainThread(connectFrames);
      },
      () => {}, // offline before it was ever cached: this run's river is silent
    );
    return () => {
      cancelled = true;
      unlink();
    };
  }
  if (backend !== 'wasm-worker') return () => {};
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
