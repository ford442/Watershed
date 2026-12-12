import { getAudioManager, AudioManager } from '../../systems/audio/AudioSystem';
import { createRng } from '../../math/random';

/** This module's seeded stream (#503 A): draws are reproducible run to run. */
// run-state: session — an audio-only stream
const random = createRng(0xc22a10c3);

// run-state: session — the page's audio graph
let audioManager: AudioManager | null = null;

const initAudio = () => {
  if (!audioManager) {
    audioManager = getAudioManager();
  }
};

export const playPaddleSound = (side: 'left' | 'right') => {
  initAudio();
  if (!audioManager) return;

  const sound = side === 'left' ? 'paddle_left' : 'paddle_right';
  const pitch = 0.95 + random() * 0.1;
  audioManager.playSound(sound, 0.8, pitch);
};

/** The capsize cue (#624 A): the hull groaning over, low. Captioned from its event (captions.ts). */
export const playCapsizeCueSound = () => {
  initAudio();
  audioManager?.playSound('raft_creak', 0.9, 0.65);
};

export const playSplashSound = (intensity: number) => {
  initAudio();
  if (!audioManager) return;

  const volume = Math.max(0.2, Math.min(1.0, intensity));
  const pitch = 0.9 + random() * 0.2;
  audioManager.playSound('water_splash', volume, pitch);
};

export const playRaftTipSound = () => {
  initAudio();
  if (!audioManager) return;
  audioManager.playSound('raft_tip', 0.9, 0.85);
};
