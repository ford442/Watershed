/**
 * kayakCues.ts — the kayak's sounds, shake, rumble and collision bursts, from its step's events
 * (#659 D). The captions are the captions module's, the river voice's the sim worker's.
 */
import { gameEvents } from '../../systems/events/GameEvents';
import { triggerCameraShake } from '../../hooks/useCameraShake';
import { emitCollisionBurst } from '../../components/CollisionParticles';
import type { ParticlePool } from '../../components/particlePool';
import { pulse } from '../../input/haptics';
import { playCapsizeCueSound, playPaddleSound, playRaftTipSound, playSplashSound } from '../RaftVehicle/audio';

import { addVoiceSplash } from '../../systems/audio/riverVoice/voiceListener';

const DEFAULT_SHAKE_SEC = 0.3;
/** Voice splash energy (|η|·dx², m³) of a full stroke's blade and of a hard hull slap. */
const BLADE_SPLASH = 0.12;
const SLAP_SPLASH = 0.4;

/** Subscribe the kayak's presentation; returns the unsubscribe. */
export function subscribeKayakCues(particles: ParticlePool): () => void {
  const offs = [
    // The blade going in and the hull coming down are the river voice's splashes too (#659 D).
    gameEvents.on('kayak-stroke', ({ side, power }) => {
      playPaddleSound(side);
      addVoiceSplash(side, BLADE_SPLASH * power);
    }),
    gameEvents.on('kayak-slap', ({ intensity }) => {
      playSplashSound(0.4 + intensity);
      addVoiceSplash('left', SLAP_SPLASH * intensity);
      addVoiceSplash('right', SLAP_SPLASH * intensity);
      pulse('impact', 0.3 + intensity * 0.4);
    }),
    gameEvents.on('kayak-eddy', ({ phase }) => {
      // The eddy grabbing the hull is felt as well as seen.
      pulse('eddy', phase === 'catch' ? 1 : 0.6);
    }),
    gameEvents.on('kayak-roll', ({ phase }) => {
      if (phase === 'window') pulse('warn', 0.8);
      else if (phase === 'rolled') playSplashSound(0.8);
    }),
    gameEvents.on('raft-splash', ({ intensity }) => playSplashSound(intensity)),
    gameEvents.on('raft-tip', () => playRaftTipSound()),
    gameEvents.on('raft-capsize-cue', () => playCapsizeCueSound()),
    gameEvents.on('vehicle-shake', ({ vehicle, intensity, duration }) => {
      if (vehicle === 'kayak') triggerCameraShake(intensity, duration ?? DEFAULT_SHAKE_SEC);
    }),
    gameEvents.on('vehicle-impact', ({ vehicle, material, point, intensity }) => {
      if (vehicle === 'kayak') emitCollisionBurst(particles, material, point, intensity);
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
