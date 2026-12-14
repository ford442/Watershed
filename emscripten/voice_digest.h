/**
 * voice_digest.h — the river voice's golden: one fixed VoiceFrame sequence,
 * rendered, hashed bit for bit (FNV-1a over every output float's 32 bits).
 *
 * The scenario's numbers are dyadic (exact in float32 and in a JS double), so
 * the host build and a JS driver of the wasm hand the voice identical frames;
 * the voice itself uses no libm transcendental (river_voice.h), so the two
 * render identical bits.
 *
 *   host:  host_smoke.cpp checks kVoiceDigest (WATERSHED_PRINT_DIGESTS=1 prints a fresh one)
 *   wasm:  src/systems/audio/riverVoice/riverVoiceDigest.integration.test.ts replays the same
 *          frames through the committed watershed_voice.wasm and parses kVoiceDigest here
 *
 * Change the scenario here and in the TS driver together, then regenerate.
 * Host only; never compiled into the wasm.
 */

#ifndef WATERSHED_VOICE_DIGEST_H
#define WATERSHED_VOICE_DIGEST_H

#include "river_voice.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>

namespace voice_digest {

// Expected digest. The TS driver parses this line; keep the format.
inline constexpr uint32_t kVoiceDigest = 0xcf9ee3aau;

inline constexpr float kSampleRate = 48000.f;
inline constexpr uint32_t kSeed = 0x5eed1234u;
/** Frames per VoiceFrame: 1/64 s at 48 kHz, rendered as 5 quanta of 128 and one of 110. */
inline constexpr int kFrameSamples = 750;
inline constexpr int kFrames = 140;

/** One band's seven floats. */
struct Band {
    float coverage, depth, speed, froude, breaking, roughness, convergence;
};

/**
 * Frame `k` of the scenario: 0-29 a tranquil pool, 30-59 rapids (a splash on
 * the left at 40), 60-79 a plunge pool loud on the right, 80-139 no frame at
 * all (the voice fades out on its own). Returns false when no frame is pushed.
 */
inline bool frameAt(int k, std::array<float, VOICE_FRAME_FLOATS>& f) {
    if (k >= 80) return false;
    f.fill(0.f);
    Band left{}, right{};
    float discharge = 40.f;
    if (k < 30) {
        left = right = Band{1.f, 1.25f, 0.3125f, 0.09375f, 0.f, 0.015625f, 0.f};
        f[6] = 1.f;
    } else if (k < 60) {
        left = Band{1.f, 0.5f, 4.f, 1.8125f, 0.25f, 0.1875f, 0.5f};
        right = Band{0.75f, 0.625f, 3.5f, 1.4375f, 0.125f, 0.125f, 0.25f};
        discharge = 54.f;
        f[6] = 0.875f;
        if (k == 40) f[3] = 1.5f;
    } else {
        left = Band{0.5f, 1.5f, 2.f, 0.5f, 0.0625f, 0.0625f, 0.f};
        right = Band{1.f, 2.f, 6.f, 2.5f, 0.625f, 0.375f, 1.25f};
        discharge = 80.f;
        f[6] = 0.75f;
        f[4] = k == 62 ? 2.25f : 0.f;
    }
    f[0] = 0.015625f;  // dt: 1/64 s
    f[1] = discharge;
    f[2] = 40.f;
    f[5] = 1.5f;  // listener height
    f[7] = k < 30 ? 0.25f : 1.75f;
    for (int side = 0; side < VOICE_SIDES; ++side) {
        for (int ring = 0; ring < VOICE_RINGS; ++ring) {
            const Band& b = side == 0 ? left : right;
            // Farther rings hold a little less water.
            const float fade = 1.f - 0.125f * static_cast<float>(ring);
            const auto at =
                static_cast<std::size_t>(VOICE_FRAME_HEADER + (side * VOICE_RINGS + ring) * VOICE_BAND_STRIDE);
            f[at + 0] = b.coverage * fade;
            f[at + 1] = b.depth;
            f[at + 2] = b.speed;
            f[at + 3] = b.froude;
            f[at + 4] = b.breaking * fade;
            f[at + 5] = b.roughness;
            f[at + 6] = b.convergence;
        }
    }
    return true;
}

struct Fnv {
    uint32_t h = 0x811c9dc5u;
    void add(float v) {
        uint32_t bits = 0;
        std::memcpy(&bits, &v, sizeof bits);
        for (int i = 0; i < 4; ++i) {
            h ^= (bits >> (8 * i)) & 0xffu;
            h *= 0x01000193u;
        }
    }
};

/** Render the scenario; `left` / `right` receive every sample (kFrames * kFrameSamples each). */
inline uint32_t render(std::vector<float>& left, std::vector<float>& right) {
    left.assign(static_cast<std::size_t>(kFrames * kFrameSamples), 0.f);
    right.assign(left.size(), 0.f);
    const uintptr_t voice = createVoice(kSampleRate, kSeed);
    std::array<float, VOICE_FRAME_FLOATS> frame{};
    std::size_t at = 0;
    for (int k = 0; k < kFrames; ++k) {
        if (frameAt(k, frame)) (void)pushVoiceFrame(voice, reinterpret_cast<uintptr_t>(frame.data()));
        int left_ = kFrameSamples;
        while (left_ > 0) {
            const int n = left_ < 128 ? left_ : 128;
            (void)renderVoice(voice, reinterpret_cast<uintptr_t>(&left[at]), reinterpret_cast<uintptr_t>(&right[at]),
                              n);
            at += static_cast<std::size_t>(n);
            left_ -= n;
        }
    }
    destroyVoice(voice);
    Fnv f;
    for (std::size_t i = 0; i < left.size(); ++i) {
        f.add(left[i]);
        f.add(right[i]);
    }
    return f.h;
}

}  // namespace voice_digest

#endif  // WATERSHED_VOICE_DIGEST_H
