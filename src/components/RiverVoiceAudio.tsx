/**
 * RiverVoiceAudio.tsx — mounts the river voice (systems/audio/riverVoice).
 *
 * The river's sound is synthesized on the audio thread from the SWE field the
 * sim worker steps: frames go worker → AudioWorklet directly. This component
 * does the two things only the page can: it tells the SWE host where the camera
 * is (the listener the worker builds each frame around), and it sets the voice's
 * gain from the River channel and the caption duck. Both are a few writes per
 * render frame; no audio passes through here.
 *
 * Mounted beside SpeedWindAudio: by ReactiveAudio (reach path) and
 * InnerExperience (default TrackManager).
 */

import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { getAudioManager } from '../systems/audio/AudioSystem';
import type { RiverVoice } from '../systems/audio/riverVoice/riverVoice';
import { lazyModule } from '../utils/lazyModule';
import { gameEvents } from '../systems/events/GameEvents';
import type { VehicleRigidBodyRef } from '../experience/types';

/**
 * The voice host (node, mix, duck, worklet loader) is its own lazy chunk: it is
 * only needed once a run's audio is up, never on the boot path. Precached all
 * the same (a dynamic import the entry reaches), so a run offline still has it.
 */
const riverVoiceModule = lazyModule(() => import('../systems/audio/riverVoice/riverVoice'));

interface RiverVoiceAudioProps {
  /** Vehicle rigid body: the listener's velocity (relative to the water it hears). */
  targetRef: React.RefObject<VehicleRigidBodyRef | null>;
  enabled?: boolean;
}

export default function RiverVoiceAudio({ targetRef, enabled = true }: RiverVoiceAudioProps) {
  const voiceRef = useRef<RiverVoice | null>(null);
  const camera = useThree((state) => state.camera);

  useEffect(() => {
    if (!enabled) return;
    const am = getAudioManager();
    if (!am) {
      console.warn('[RiverVoiceAudio] AudioManager not initialized.');
      return;
    }
    let cancelled = false;
    riverVoiceModule
      .load()
      .then(({ createRiverVoice }) =>
        createRiverVoice({
          listener: am.getListener(),
          routeAcoustics: (source, stem) => am.routeAcoustics(source, stem),
          unrouteAcoustics: (source) => am.unrouteAcoustics(source),
        }),
      )
      .then((voice) => {
        if (!voice) return;
        if (cancelled) {
          voice.dispose();
          return;
        }
        voiceRef.current = voice;
      })
      .catch((err: unknown) => {
        console.warn('[RiverVoiceAudio] voice setup failed', err);
      });
    return () => {
      cancelled = true;
      voiceRef.current?.dispose();
      voiceRef.current = null;
    };
  }, [enabled]);

  useEffect(() => {
    const offRunReset = gameEvents.on('watershed-run-reset', () => voiceRef.current?.reset());
    // Captions are emitted only while the player has them on.
    const offCaption = gameEvents.on('caption', (caption) => voiceRef.current?.duck(caption.priority));
    return () => {
      offRunReset();
      offCaption();
    };
  }, []);

  useFrame((_, delta) => {
    const voice = voiceRef.current;
    if (!enabled || !voice) return;
    const body = targetRef?.current;
    voice.listen(camera, body && typeof body.linvel === 'function' ? body.linvel() : null);
    voice.update(delta, getAudioManager()?.getRiverVolume() ?? 1);
  });

  return null;
}
