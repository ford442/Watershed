/**
 * river_voice_fuzz.cpp — libFuzzer target over the river voice (host only).
 *
 * The worklet trusts the sim worker for every VoiceFrame float; this holds the
 * voice to its contract for any frame JS could send:
 *   - a frame with a non-finite float is WS_REJECTED and one outside its
 *     documented range WS_BAD_ARG — the voice's output is then the same as if
 *     the frame had never been pushed;
 *   - whatever was accepted, every rendered sample is finite and in [-1, 1],
 *     and the bubble pool never passes VOICE_MAX_BUBBLES;
 *   - render counts, sample rates and seeds JS could pass (negative, zero,
 *     past the caps) are refused or served without touching memory past the
 *     buffers (ASan / UBSan are on in this build).
 * Three kinds of frame float:
 *   physical  uniform inside the field's range;
 *   edge      the range's ends, or one value in four NaN, ±inf, a denormal or
 *             ±0 (fuzz::Input::special);
 *   raw       any float bit pattern.
 *
 *   pnpm test:native:fuzz              # every target, 60 s each
 *   FUZZ_TARGETS=voice pnpm test:native:fuzz
 */

#include "fuzz_input.h"
#include "river_voice.h"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <span>
#include <vector>

namespace {

using fuzz::ptr;

void require(bool ok, const char* what) {
    if (!ok) {
        std::fprintf(stderr, "river_voice_fuzz: %s\n", what);
        std::abort();
    }
}

struct Range {
    float lo, hi;
};

/** voice_abi.def's documented ranges, header then one band (the voice's own tables, restated). */
constexpr Range kHeader[VOICE_FRAME_HEADER] = {
    {0.f, VOICE_FRAME_MAX_DT}, {0.f, 1e6f}, {0.f, 1e6f},   {0.f, 1e4f}, {0.f, 1e4f},
    {-100.f, 1000.f},          {0.f, 1.f},  {0.f, 1000.f},
};
constexpr Range kBand[VOICE_BAND_STRIDE] = {
    {0.f, 1.f}, {0.f, 100.f}, {0.f, 100.f}, {0.f, 100.f}, {0.f, 1.f}, {0.f, 100.f}, {-1000.f, 1000.f},
};

Range rangeOf(std::size_t i) {
    return i < VOICE_FRAME_HEADER ? std::span<const Range>(kHeader)[i]
                                  : std::span<const Range>(kBand)[(i - VOICE_FRAME_HEADER) % VOICE_BAND_STRIDE];
}

enum class Kind : std::uint8_t { Physical, Edge, Raw };

using Frame = std::vector<float>;

void fill(fuzz::Input& in, Kind kind, Frame& f) {
    for (std::size_t i = 0; i < f.size(); ++i) {
        const Range r = rangeOf(i);
        switch (kind) {
            case Kind::Physical:
                f.at(i) = in.range(r.lo, r.hi);
                break;
            case Kind::Edge:
                f.at(i) = in.orSpecial(in.coin() ? r.lo : r.hi);
                break;
            default:
                f.at(i) = in.raw();
                break;
        }
    }
}

/** What pushVoiceFrame must answer for `f`, from the contract alone. */
int expectedStatus(const Frame& f) {
    bool outside = false;
    for (std::size_t i = 0; i < f.size(); ++i) {
        const float x = f.at(i);
        if (!std::isfinite(x)) return WS_REJECTED;
        const Range r = rangeOf(i);
        if (x < r.lo || x > r.hi) outside = true;
    }
    return outside ? WS_BAD_ARG : WS_OK;
}

/** A render count JS might send: usually a quantum or less, sometimes 0, negative or past the cap. */
int renderCount(fuzz::Input& in) {
    switch (in.u32() % 8u) {
        case 0:
            return 0;
        case 1:
            return -in.pick(1, 1 << 20);
        case 2:
            return VOICE_MAX_RENDER_FRAMES + in.pick(1, 1 << 20);
        case 3:
            return in.pick(129, VOICE_MAX_RENDER_FRAMES);
        default:
            return in.pick(1, 128);
    }
}

}  // namespace

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
    fuzz::Input in{data, size};
    // Two voices, one seed: `voice` is fed every frame, `twin` only the
    // accepted ones. A refused frame must leave no trace, so both render the
    // same bits throughout.
    const float rate = in.coin() ? in.orSpecial(in.range(1000.f, 400000.f)) : 48000.f;
    const uint32_t seed = in.u32();
    const uintptr_t voice = createVoice(rate, seed);
    const uintptr_t twin = createVoice(rate, seed);
    const bool rateOk = std::isfinite(rate) && rate >= static_cast<float>(VOICE_MIN_SAMPLE_RATE) &&
                        rate <= static_cast<float>(VOICE_MAX_SAMPLE_RATE);
    require((voice != 0) == rateOk && (twin != 0) == rateOk, "createVoice accepted a bad rate or refused a good one");
    if (!rateOk) return 0;

    std::vector<float> l(VOICE_MAX_RENDER_FRAMES, 7.f), r(VOICE_MAX_RENDER_FRAMES, 7.f);
    std::vector<float> tl(VOICE_MAX_RENDER_FRAMES, 7.f), tr(VOICE_MAX_RENDER_FRAMES, 7.f);
    Frame f(VOICE_FRAME_FLOATS);
    const int steps = in.pick(1, 12);
    for (int s = 0; s < steps; ++s) {
        const auto kind = static_cast<Kind>(in.u32() % 3u);
        fill(in, kind, f);
        const int want = expectedStatus(f);
        const int got = pushVoiceFrame(voice, ptr(f));
        require(got == want, "pushVoiceFrame's status disagrees with the frame contract");
        if (got == WS_OK) require(pushVoiceFrame(twin, ptr(f)) == WS_OK, "the twin refused an accepted frame");
        if (in.u32() % 16u == 0) {
            require(resetVoice(voice) == WS_OK && resetVoice(twin) == WS_OK, "resetVoice");
        }

        const int n = renderCount(in);
        const int status = renderVoice(voice, ptr(l), ptr(r), n);
        if (n < 0) {
            require(status == WS_REJECTED, "a negative render count was not refused");
        } else if (n > VOICE_MAX_RENDER_FRAMES) {
            require(status == WS_BAD_ARG, "a render past VOICE_MAX_RENDER_FRAMES was not refused");
        } else {
            require(status == WS_OK, "a valid render was refused");
            require(renderVoice(twin, ptr(tl), ptr(tr), n) == WS_OK, "the twin's render was refused");
            for (std::size_t i = 0; i < static_cast<std::size_t>(n); ++i) {
                require(std::isfinite(l[i]) && std::isfinite(r[i]), "a rendered sample is non-finite");
                require(std::abs(l[i]) <= 1.f && std::abs(r[i]) <= 1.f, "a rendered sample left [-1, 1]");
                require(l[i] == tl[i] && r[i] == tr[i], "a refused frame changed the voice's output");
            }
        }
        require(probeVoice(voice).activeBubbles <= VOICE_MAX_BUBBLES, "the bubble pool overflowed");
    }
    destroyVoice(voice);
    destroyVoice(twin);
    return 0;
}
