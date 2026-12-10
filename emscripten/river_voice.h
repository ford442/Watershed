/**
 * river_voice.h — the river's voice: a granular / modal water synth driven by
 * the SWE field (host-clean; compiled into watershed_voice.wasm and the host
 * smoke / fuzzer).
 *
 * The sim worker publishes a VoiceFrame per SWE step (voice_abi.def documents
 * the layout): banded flow statistics left and right of the listener — wet
 * coverage, depth, speed, Froude number, breaking share, surface roughness,
 * convergence — plus the routed discharge and the splash energy that entered
 * the field. The voice turns each frame into synthesis targets and ramps to
 * them over the frame's dt, so the audio thread interpolates between frames:
 *
 *   turbulence  white noise through a 4-band state-variable filter bank per
 *               side, its spectral tilt set by the Froude number (tranquil
 *               water murmurs low, supercritical water hisses bright), its
 *               level by coverage x speed^1.5 per distance ring
 *   grains      amplitude grains on the turbulence: sparse and deep in
 *               subcritical flow (the babble of a brook), dense and shallow
 *               in rapids
 *   bubbles     up to VOICE_MAX_BUBBLES modal resonators at the Minnaert
 *               frequency of their radius (f0 = 3.28 / r Hz), with van den
 *               Doel's damping and rising chirp, spawned by breaking fronts,
 *               convergence and splashes; radii from an r^-3 power law
 *   rumble      low-passed noise whose level and cutoff follow the routed
 *               discharge over the nominal one
 *   stereo      the left bands feed the left channel, the right bands the
 *               right, with a little cross-feed; bubbles pan within their side
 *
 * Determinism: only +, -, *, /, sqrt, floor and ldexp (no libm transcendental:
 * sin / cos / tan / exp are the polynomials in this TU and common.h's
 * sweExpNeg), IEEE float with -ffp-contract=off on both builds, one xorshift
 * stream. So a VoiceFrame sequence renders the same bits on the host and in
 * the wasm (voice_digest.h, riverVoiceDigest.integration.test.ts).
 *
 * Statuses are the native module's (common.h): WS_OK, WS_REJECTED (a null
 * pointer or a non-finite float: nothing written), WS_BAD_ARG (finite, past a
 * documented range: nothing written).
 */

#ifndef WATERSHED_RIVER_VOICE_H
#define WATERSHED_RIVER_VOICE_H

#include "common.h"
#include "voice_abi_generated.h"
#include <cstdint>

/** Minnaert resonance (Hz) of an air bubble of `radius` m in water at one atmosphere. */
float minnaertFrequency(float radius) noexcept;

/** Smallest / largest bubble radius the spawner draws (m) before the per-side scale. */
inline constexpr float VOICE_BUBBLE_MIN_RADIUS = 0.35e-3f;
inline constexpr float VOICE_BUBBLE_MAX_RADIUS = 9e-3f;

/** A voice's synthesis state at the end of its last render, for the host smoke (not exported). */
struct VoiceProbe {
    /** Turbulence band gains, [side * 4 + band]. */
    float turbulence[8];
    float rumbleGain;
    float rumbleCutoffHz;
    float bubbleRate[2];
    float grainRate[2];
    float grainDepth[2];
    int activeBubbles;
    /** Bubbles spawned since createVoice / resetVoice. */
    int bubblesSpawned;
};

/** The probe of `voice`; zeros for 0. Host only (host_smoke.cpp, river_voice_fuzz.cpp). */
VoiceProbe probeVoice(uintptr_t voice) noexcept;

/** A silent voice at `sampleRate` Hz; 0 outside [VOICE_MIN_SAMPLE_RATE, VOICE_MAX_SAMPLE_RATE] or on a failed allocation. */
[[nodiscard]] uintptr_t createVoice(float sampleRate, uint32_t seed);

/** Free a voice from createVoice; 0 is a no-op. */
void destroyVoice(uintptr_t voice);

/** `count` zeroed floats; 0 for a count outside [1, VOICE_MAX_RENDER_FRAMES]. */
[[nodiscard]] uintptr_t allocateVoiceBuffer(int count);

/** Free a pointer from allocateVoiceBuffer. */
void freeVoiceBuffer(uintptr_t ptr);

/**
 * The next VoiceFrame (VOICE_FRAME_FLOATS floats at `framePtr`): every target
 * moves to the frame's, reached after its dt. WS_REJECTED for a null voice or
 * frame or any non-finite float; WS_BAD_ARG for a finite float outside its
 * documented range (voice_abi.def). Neither changes the voice.
 */
[[nodiscard]] int pushVoiceFrame(uintptr_t voice, uintptr_t framePtr);

/**
 * Render `frames` stereo samples, each finite and in [-1, 1]. WS_REJECTED for a
 * null voice or channel or a negative count, WS_BAD_ARG past
 * VOICE_MAX_RENDER_FRAMES; nothing is written then. 0 frames is WS_OK.
 */
[[nodiscard]] int renderVoice(uintptr_t voice, uintptr_t leftPtr, uintptr_t rightPtr, int frames);

/** Silence now: levels, grains and bubbles to zero (a run reset). WS_REJECTED for a null voice. */
[[nodiscard]] int resetVoice(uintptr_t voice);

#endif  // WATERSHED_RIVER_VOICE_H
