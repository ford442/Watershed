/**
 * ReactiveAudio.tsx
 *
 * Real-time reactive audio layer for Watershed.
 * - Ambient music crossfades between low/medium/high intensity based on flowSpeed + player velocity
 * - SFX loop scales rapids roar with current strength
 * - Positional audio for transition segments (waterfall roar)
 * - Splash one-shots triggered by speed + turbulence
 * - Speed-based wind bed via SpeedWindAudio (feel-of-velocity), and the river voice
 *   (RiverVoiceAudio: the SWE field's own sound, synthesized on the audio thread)
 *
 * Uses Three.js native Audio / PositionalAudio with buffers from AssetCache.audioBuffers
 * and falls back to AudioManager SOUND_LIBRARY for local dev.
 */

import { useEffect, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { getAudioManager } from '../systems/audio/AudioSystem';
import { AssetCache } from '../systems/reach/reachAssetCache';
import { REACH_API_BASE } from '../constants/game';
import { AUDIO_CONFIG } from '../constants/audioConfig';
import { useGameStore } from '../systems/GameState';
import { getActiveSurvivalModifiers } from '../systems/journey/runSession';
import { useLOD } from '../systems/lod/LODManager';
import { gameEvents } from '../systems/events/GameEvents';
import { liveSetPieceAt } from '../systems/map/liveChunkManager';
import type { SetPieceKind } from '../systems/map/setPiece';
import {
  createReactiveMixFrame,
  createReactiveMixState,
  stepReactiveMix,
  type ReactiveMixInputs,
} from '../systems/audio/reactiveMix';
import { isGlacialBiome } from '../configs/TrackBiomes';
import SpeedWindAudio from './SpeedWindAudio';
import RiverVoiceAudio from './RiverVoiceAudio';
import type { ReachManifest } from '../systems/reach/reachTypes';
import type { NormalizedSegment } from '../systems/reach/ReachNormalizer';
import type { VehicleRigidBodyRef } from '../experience/types';

interface ReactiveAudioProps {
  /** Vehicle rigid body ref */
  targetRef: React.RefObject<VehicleRigidBodyRef | null>;
  /** Reach identifier (for AssetCache lookup) */
  reachId?: string | undefined;
  /** Reach manifest (for transition segment info) */
  manifest?: ReachManifest | undefined;
  /** Normalized segments (for transition segment position) */
  reachSegments?: NormalizedSegment[];
}

/** Player position for the positional-transition fade, rewritten each frame (#521 F). */
const _playerPos = new THREE.Vector3();

/** How loud the positional transition stem is in each set-piece. */
const TRANSITION_BOOST: Record<SetPieceKind, number> = {
  approach: 0.75,
  waterfall: 1.0,
  splash: 0.5,
  pond: 0.5,
  rapids: 0.5,
  slot: 0.5,
  none: 0.25,
};
/** The mix step's argument and result, rewritten each frame (#521 D). */
const mixInputs = {} as ReactiveMixInputs;
const mixFrame = createReactiveMixFrame();

function resolveAudioBuffer(
  reachId: string | undefined,
  assetId: string,
  fallbackName: string
): AudioBuffer | null {
  // 1. Try Reach-specific preloaded buffer from AssetCache
  if (reachId) {
    const manifest = AssetCache.reaches.get(reachId);
    const asset = manifest?.requiredAssets?.audio?.find((a) => a.id === assetId);
    if (asset) {
      const fullUrl =
        asset.url.startsWith('http://') ||
        asset.url.startsWith('https://') ||
        asset.url.startsWith('/')
          ? asset.url
          : `${REACH_API_BASE}/${reachId}/assets/${asset.url}`;
      const buf = AssetCache.audioBuffers.get(fullUrl);
      if (buf) return buf;
    }
  }

  // 2. Fallback to AudioManager default library
  const am = getAudioManager();
  if (am) {
    const buf = am.getBuffer(fallbackName);
    if (buf) return buf;
  }

  return null;
}

export default function ReactiveAudio({
  targetRef,
  reachId,
  manifest,
  reachSegments,
}: ReactiveAudioProps) {
  const { scene } = useThree();

  // Ambient layer refs
  const ambientLowRef = useRef<THREE.Audio | null>(null);
  const ambientMidRef = useRef<THREE.Audio | null>(null);
  const ambientHighRef = useRef<THREE.Audio | null>(null);

  // SFX layer refs
  const sfxRapidsRef = useRef<THREE.Audio | null>(null);
  const sfxWhooshRef = useRef<THREE.Audio | null>(null);
  const sfxColdWindRef = useRef<THREE.Audio | null>(null);
  const sfxIceCrackRef = useRef<THREE.Audio | null>(null);
  const posTransitionRef = useRef<THREE.PositionalAudio | null>(null);

  // Lerped volume targets
  const volumesRef = useRef(createReactiveMixState());

  const flowRef = useRef({
    flowSpeed: 1,
    turbulence: 0,
    state: 'Normal',
  });

  const [audioReady, setAudioReady] = useState(false);
  const currentSegmentIndex = useGameStore((s) => s.currentSegmentIndex);
  const currentBiomeId = useGameStore((s) => s.currentBiome);
  const { quality } = useLOD();

  // ========================================================================
  // Initialize audio nodes
  // ========================================================================
  useEffect(() => {
    const am = getAudioManager();
    if (!am) {
      console.warn('[ReactiveAudio] AudioManager not initialized. Call initAudio(camera) first.');
      return;
    }
    const listener = am.getListener();
    // loadSound waits for the unlock gesture, so this await can span minutes;
    // a cleanup in the meantime must stop setup from creating orphan voices.
    let cancelled = false;

    const setup = async () => {
      // Preload fallback sounds if needed
      const fallbackNames = [
        AUDIO_CONFIG.defaultAmbientTracks.low,
        AUDIO_CONFIG.defaultAmbientTracks.mid,
        AUDIO_CONFIG.defaultAmbientTracks.high,
        AUDIO_CONFIG.defaultSfxTracks.rapids,
        AUDIO_CONFIG.defaultSfxTracks.whoosh,
        AUDIO_CONFIG.defaultSfxTracks.splash,
        AUDIO_CONFIG.defaultSfxTracks.coldWind,
        AUDIO_CONFIG.defaultSfxTracks.iceCrack,
      ];
      await Promise.all(fallbackNames.map((n) => am.loadSound(n)));
      if (cancelled) return;

      const lowBuf = resolveAudioBuffer(reachId, 'ambient_low', AUDIO_CONFIG.defaultAmbientTracks.low);
      const midBuf = resolveAudioBuffer(reachId, 'ambient_mid', AUDIO_CONFIG.defaultAmbientTracks.mid);
      const highBuf = resolveAudioBuffer(reachId, 'ambient_high', AUDIO_CONFIG.defaultAmbientTracks.high);
      const rapidsBuf = resolveAudioBuffer(reachId, 'sfx_rapids', AUDIO_CONFIG.defaultSfxTracks.rapids);
      const whooshBuf = resolveAudioBuffer(reachId, 'sfx_whoosh', AUDIO_CONFIG.defaultSfxTracks.whoosh);
      const coldWindBuf = resolveAudioBuffer(reachId, 'sfx_cold_wind', AUDIO_CONFIG.defaultSfxTracks.coldWind);
      const iceCrackBuf = resolveAudioBuffer(reachId, 'sfx_ice_crack', AUDIO_CONFIG.defaultSfxTracks.iceCrack);

      if (lowBuf) {
        ambientLowRef.current = new THREE.Audio(listener);
        ambientLowRef.current.setBuffer(lowBuf);
        ambientLowRef.current.setLoop(true);
        ambientLowRef.current.setVolume(0);
        ambientLowRef.current.play();
      }
      if (midBuf) {
        ambientMidRef.current = new THREE.Audio(listener);
        ambientMidRef.current.setBuffer(midBuf);
        ambientMidRef.current.setLoop(true);
        ambientMidRef.current.setVolume(0);
        ambientMidRef.current.play();
      }
      if (highBuf) {
        ambientHighRef.current = new THREE.Audio(listener);
        ambientHighRef.current.setBuffer(highBuf);
        ambientHighRef.current.setLoop(true);
        ambientHighRef.current.setVolume(0);
        ambientHighRef.current.play();
      }
      if (rapidsBuf) {
        sfxRapidsRef.current = new THREE.Audio(listener);
        sfxRapidsRef.current.setBuffer(rapidsBuf);
        sfxRapidsRef.current.setLoop(true);
        sfxRapidsRef.current.setVolume(0);
        sfxRapidsRef.current.play();
      }
      if (whooshBuf) {
        sfxWhooshRef.current = new THREE.Audio(listener);
        sfxWhooshRef.current.setBuffer(whooshBuf);
        sfxWhooshRef.current.setLoop(true);
        sfxWhooshRef.current.setVolume(0);
        sfxWhooshRef.current.play();
      }
      if (coldWindBuf) {
        sfxColdWindRef.current = new THREE.Audio(listener);
        sfxColdWindRef.current.setBuffer(coldWindBuf);
        sfxColdWindRef.current.setLoop(true);
        sfxColdWindRef.current.setVolume(0);
        sfxColdWindRef.current.play();
      }
      if (iceCrackBuf) {
        sfxIceCrackRef.current = new THREE.Audio(listener);
        sfxIceCrackRef.current.setBuffer(iceCrackBuf);
        sfxIceCrackRef.current.setLoop(true);
        sfxIceCrackRef.current.setVolume(0);
        sfxIceCrackRef.current.setPlaybackRate(0.85);
        sfxIceCrackRef.current.play();
      }

      // Positional transition audio (waterfall / slot canyon roar)
      if (manifest && reachSegments) {
        const tIdx = manifest.transition.segmentIndex;
        const tSeg = reachSegments[tIdx];
        if (tSeg?.segmentPath) {
          const center = tSeg.segmentPath.getPoint(0.5);
          const tBuf = resolveAudioBuffer(reachId, 'sfx_transition', AUDIO_CONFIG.defaultSfxTracks.transition);
          if (tBuf && isFinite(center.x) && isFinite(center.y) && isFinite(center.z)) {
            posTransitionRef.current = new THREE.PositionalAudio(listener);
            posTransitionRef.current.setBuffer(tBuf);
            posTransitionRef.current.setLoop(true);
            posTransitionRef.current.setRefDistance(AUDIO_CONFIG.positional.transitionRefDistance);
            posTransitionRef.current.setRolloffFactor(AUDIO_CONFIG.positional.transitionRolloff);
            posTransitionRef.current.setVolume(0);
            posTransitionRef.current.position.copy(center);
            posTransitionRef.current.play();
            scene.add(posTransitionRef.current);
          }
        }
      }

      setAudioReady(true);
    };

    setup().catch((err: unknown) => {
      console.warn('[ReactiveAudio] setup failed', err);
    });

    return () => {
      cancelled = true;
      const mgr = getAudioManager();
      [ambientLowRef, ambientMidRef, ambientHighRef, sfxRapidsRef, sfxWhooshRef, posTransitionRef].forEach((ref) => {
        if (ref.current) mgr?.unrouteAcoustics(ref.current);
      });
      [ambientLowRef, ambientMidRef, ambientHighRef, sfxRapidsRef, sfxWhooshRef, sfxColdWindRef, sfxIceCrackRef].forEach((ref) => {
        if (ref.current) {
          ref.current.stop();
          ref.current.disconnect();
          ref.current = null;
        }
      });
      if (posTransitionRef.current) {
        posTransitionRef.current.stop();
        posTransitionRef.current.disconnect();
        scene.remove(posTransitionRef.current);
        posTransitionRef.current = null;
      }
      setAudioReady(false);
    };
  }, [reachId, manifest, reachSegments, scene]);

  // Canyon acoustics routing. Whether the walls are enclosing (and how much)
  // is decided per biome by useCanyonAcoustics; the manager re-routes these
  // layers whenever that changes. Only the rapids stem gets early reflections.
  useEffect(() => {
    if (!audioReady) return;
    const am = getAudioManager();
    if (!am) return;

    [ambientLowRef, ambientMidRef, ambientHighRef, sfxWhooshRef, posTransitionRef].forEach((ref) => {
      if (ref.current) am.routeAcoustics(ref.current, 'bed');
    });
    if (sfxRapidsRef.current) am.routeAcoustics(sfxRapidsRef.current, 'rapids');
  }, [audioReady]);

  // ========================================================================
  // Listen to global flow events
  // ========================================================================
  useEffect(() => {
    const offFlow = gameEvents.on('water-flow-update', (detail) => {
      flowRef.current = {
        flowSpeed: detail.flowSpeed ?? 1,
        turbulence: detail.turbulence ?? 0,
        state: detail.state ?? 'Normal',
      };
    });
    const offRunReset = gameEvents.on('watershed-run-reset', () => {
      flowRef.current = { flowSpeed: 1, turbulence: 0, state: 'Normal' };
      volumesRef.current = createReactiveMixState();
    });
    const onDemolition = () => {
      // Brief biome duck so the demolition rumble reads over ambient stems.
      volumesRef.current.low *= 0.45;
      volumesRef.current.mid *= 0.55;
      volumesRef.current.high *= 0.65;
      volumesRef.current.transition = Math.max(volumesRef.current.transition, 0.9);
    };
    const offPillar = gameEvents.on('pillarBreak', onDemolition);
    // A trestle board giving way is the same beat (it had no listener before #503 C).
    const offTrestle = gameEvents.on('trestleBreak', onDemolition);
    return () => {
      offFlow();
      offRunReset();
      offPillar();
      offTrestle();
    };
  }, []);

  // ========================================================================
  // Per-frame volume mixing and splash triggers
  // ========================================================================
  useFrame((_, delta) => {
    if (!audioReady || !targetRef?.current) return;

    // Guard against non-finite delta values (first frame, tab background/foreground)
    if (!isFinite(delta) || delta <= 0) return;

    const body = targetRef.current;
    const vel = body.linvel();
    const velX = isFinite(vel.x) ? vel.x : 0;
    const velZ = isFinite(vel.z) ? vel.z : 0;
    const playerSpeed = Math.sqrt(velX * velX + velZ * velZ);
    const rawFlowSpeed = flowRef.current.flowSpeed;
    const flowSpeed = isFinite(rawFlowSpeed) ? rawFlowSpeed : 1;
    const turbulence = isFinite(flowRef.current.turbulence) ? flowRef.current.turbulence : 0;

    // Channel multipliers from the settings panel, layered on TOP of the ducking
    // (never an override). `AUDIO_CONFIG.masterVolume` remains the baseline
    // mix constant; the store channels scale it. Read transiently from the
    // AudioManager singleton so slider drags don't re-render this subtree.
    const amMix = getAudioManager();
    const music = AUDIO_CONFIG.masterVolume * (amMix?.getMusicVolume() ?? 1);
    const sfx = AUDIO_CONFIG.masterVolume * (amMix?.getSfxVolume() ?? 1);

    // The mix itself is pure (systems/audio/reactiveMix.ts): Director mode renders the same step offline.
    mixInputs.delta = delta;
    mixInputs.playerSpeed = playerSpeed;
    mixInputs.flowSpeed = flowSpeed;
    mixInputs.turbulence = turbulence;
    mixInputs.lowQuality = quality === 'low';
    mixInputs.glacial = isGlacialBiome(currentBiomeId);
    mixInputs.music = music;
    mixInputs.sfx = sfx;
    // Wetness muffles the water-contact SFX channels (rapids/whoosh/splash) —
    // a soaked player rides lower in the roar. See SurvivalModifiers.sfxWetnessMultiplier.
    mixInputs.wetnessMuffle = getActiveSurvivalModifiers()?.sfxWetnessMultiplier ?? 1;
    const v = volumesRef.current;
    if (!stepReactiveMix(v, mixInputs, mixFrame)) return;
    const { gains, lerp } = mixFrame;

    ambientLowRef.current?.setVolume(gains.low);
    ambientMidRef.current?.setVolume(gains.mid);
    ambientHighRef.current?.setVolume(gains.high);
    sfxRapidsRef.current?.setVolume(gains.rapids);
    sfxWhooshRef.current?.setVolume(gains.whoosh);
    sfxColdWindRef.current?.setVolume(gains.coldWind);
    sfxIceCrackRef.current?.setVolume(gains.iceCrack);

    // Positional transition volume based on distance
    if (posTransitionRef.current) {
      const playerPos = _playerPos.copy(body.translation());
      const distance = playerPos.distanceTo(posTransitionRef.current.position);
      const fade =
        1 -
        Math.min(
          1,
          distance / AUDIO_CONFIG.positional.transitionFadeDistance
        );
      const phaseBoost = TRANSITION_BOOST[liveSetPieceAt(currentSegmentIndex).kind];
      const targetTransition = fade * AUDIO_CONFIG.positional.transitionMaxVolume * phaseBoost;
      v.transition += (targetTransition - v.transition) * lerp;
      
      // Harden: reset any NaN values back to 0
      if (!isFinite(v.transition)) v.transition = 0;
      
      const transitionVol = v.transition * sfx;
      if (isFinite(transitionVol)) {
        posTransitionRef.current.setVolume(transitionVol);
      }
    }

    const am = getAudioManager();
    am?.setReactiveVolumes({
      low: v.low,
      mid: v.mid,
      high: v.high,
      rapids: v.rapids,
      whoosh: v.whoosh,
      transition: v.transition,
    });

    // Splash one-shots
    if (mixFrame.splash && am) {
      am.playSound(AUDIO_CONFIG.defaultSfxTracks.splash, mixFrame.splash.volume, mixFrame.splash.pitch);
    }
  });

  // Speed-based wind bed and the river's own voice — shared components; neither alters other channels.
  return (
    <>
      <SpeedWindAudio targetRef={targetRef} />
      <RiverVoiceAudio targetRef={targetRef} />
    </>
  );
}
