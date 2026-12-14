/**
 * riverVoice.ts — the river's own voice, on the page's audio graph.
 *
 * One AudioWorkletNode (worklets/riverVoice.worklet.ts) synthesizes the river
 * from the SWE field: the sim worker builds a VoiceFrame per step around the
 * listener and posts it straight to the audio thread (linkVoiceToSim). This
 * module only places that node in the mix:
 *
 *   node → THREE.Audio (gain = river channel × caption duck × RIVER_GAIN)
 *        → canyon acoustics as the 'rapids' stem (early reflections + reverb,
 *          wetness muffle — acousticRouting.ts) → the listener's master gain
 *
 * and tells the SWE host where to listen from (voiceListener.ts). Nothing per
 * frame crosses to the audio thread from here; the gain is written only when
 * it moves. Reduced motion has no effect on it; the River slider in Options does.
 */

import * as THREE from 'three';
import { createRiverVoiceNode, loadRiverVoiceWorklet, riverVoiceWasm } from './riverVoiceWorklet';
import { RiverVoiceDuck } from './riverVoiceDuck';
import { setVoiceListener, setVoiceListenerActive } from './voiceListener';
import type { RiverVoiceFailure, RiverVoiceMessage } from './riverVoiceMessages';
import type { AcousticStem, RoutableAudio } from '../acousticRouting';
import { linkVoiceToSim } from '../../../sim/linkVoiceToSim';

/** The voice's level at a full River channel (the limiter inside keeps it in [-1, 1]). */
export const RIVER_GAIN = 0.85;
/** The voice's noise seed: fixed, so a given river sounds the same on every run. */
const RIVER_SEED = 0x52495652;

export interface RiverVoice {
  readonly audio: THREE.Audio<AudioNode>;
  /**
   * Where to listen from this render frame: the camera's pose and the vehicle's
   * velocity (null: at rest), written to voiceListener for the next STEP.
   */
  listen(camera: THREE.Camera, velocity: { x: number; z: number } | null): void;
  /** Advance one render frame: the duck, then the gain if it moved. Returns the gain set. */
  update(delta: number, riverVolume: number): number;
  /** A caption went up (captions on only): duck under it. */
  duck(priority: number): void;
  /** Run reset: silence now, the next frame ramps up from there. */
  reset(): void;
  dispose(): void;
}

export interface RiverVoiceDeps {
  listener: THREE.AudioListener;
  /** Canyon acoustics (AudioManager.routeAcoustics / unrouteAcoustics). */
  routeAcoustics?: (source: RoutableAudio, stem: AcousticStem) => void;
  unrouteAcoustics?: (source: RoutableAudio) => void;
  /** Overrides for tests. */
  loadWorklet?: (ctx: BaseAudioContext) => Promise<boolean>;
  loadWasm?: () => Promise<ArrayBuffer | null>;
  createNode?: (ctx: BaseAudioContext, bytes: ArrayBuffer, seed: number) => AudioWorkletNode | null;
  link?: (connectFrames: (port: MessagePort) => void) => () => void;
}

/** The voice on `node`, already loaded. */
export function riverVoiceOnNode(deps: RiverVoiceDeps, node: AudioWorkletNode): RiverVoice {
  const audio = new THREE.Audio(deps.listener);
  audio.setNodeSource(node);
  audio.setVolume(0);
  deps.routeAcoustics?.(audio, 'rapids');
  const post = (message: RiverVoiceMessage, transfer: Transferable[] = []) => node.port.postMessage(message, transfer);
  node.port.onmessage = (event: MessageEvent<RiverVoiceFailure>) => {
    if (event.data?.type === 'failed') console.info('[RiverVoice] the voice did not start:', event.data.error);
  };
  const unlink = (deps.link ?? linkVoiceToSim)((port) => post({ type: 'frames', port }, [port]));
  setVoiceListenerActive(true);
  const duck = new RiverVoiceDuck();
  let lastGain = -1;
  let disposed = false;
  // Reused every frame: no allocation per render frame.
  const position = new THREE.Vector3();
  const forward = new THREE.Vector3();

  return {
    audio,
    listen(camera, velocity) {
      if (disposed) return;
      camera.getWorldPosition(position);
      // getWorldDirection refreshes matrixWorld; its column 1 is the camera's up axis.
      camera.getWorldDirection(forward);
      const m = camera.matrixWorld.elements;
      setVoiceListener(
        position.x, position.y, position.z,
        forward.x, forward.y, forward.z,
        m[4] ?? 0, m[6] ?? 0,
        velocity?.x ?? 0, velocity?.z ?? 0,
      );
    },
    update(delta, riverVolume) {
      if (disposed) return 0;
      const channel = Number.isFinite(riverVolume) ? Math.max(0, Math.min(1, riverVolume)) : 0;
      const gain = RIVER_GAIN * channel * duck.step(delta);
      if (Math.abs(gain - lastGain) > 1e-3) {
        audio.setVolume(gain);
        lastGain = gain;
      }
      return lastGain;
    },
    duck(priority) {
      duck.trigger(priority);
    },
    reset() {
      if (disposed) return;
      duck.reset();
      post({ type: 'reset' });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      setVoiceListenerActive(false);
      unlink();
      post({ type: 'dispose' });
      node.port.onmessage = null;
      deps.unrouteAcoustics?.(audio);
      audio.disconnect();
      node.disconnect();
    },
  };
}

/**
 * Build the voice. Resolves null when the context cannot host it (no
 * AudioWorklet, the module or the wasm failed to load): the river is then silent.
 */
export async function createRiverVoice(deps: RiverVoiceDeps): Promise<RiverVoice | null> {
  const ctx = deps.listener.context;
  if (!ctx) return null;
  const [loaded, bytes] = await Promise.all([
    (deps.loadWorklet ?? loadRiverVoiceWorklet)(ctx),
    (deps.loadWasm ?? riverVoiceWasm)(),
  ]);
  if (!loaded || !bytes) return null;
  const node = (deps.createNode ?? createRiverVoiceNode)(ctx, bytes, RIVER_SEED);
  return node ? riverVoiceOnNode(deps, node) : null;
}
