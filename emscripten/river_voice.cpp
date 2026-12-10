/**
 * river_voice.cpp — the river voice (see river_voice.h for the model).
 *
 * One render call runs in chunks of kBlock samples; each chunk in sub-blocks of
 * kSub. Per sample: the noise, both sides' filter banks (two 4-lane SVFs), the
 * per-sample gain ramps, the grain envelopes and the rumble. Per sub-block:
 * the k-rate ramps (grain rate / depth, bubble rate / scale, rumble cutoff),
 * bubble spawns, the bubbles' chirp, then every live bubble group over the
 * sub-block's samples. Bubble groups accumulate 4-lane per sample (no
 * horizontal add in the inner loop) and are summed once per sample after.
 *
 * Nothing allocates after createVoice; there is no global state, so voices
 * (and the fuzzer's inputs) are independent.
 */

#include "river_voice.h"
#include "simdf32.h"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <span>

namespace {

constexpr int kBlock = 128;
constexpr int kSub = 16;
constexpr int kMaxBubbles = VOICE_MAX_BUBBLES;
static_assert(kMaxBubbles % 4 == 0, "bubbles run in groups of four");
static_assert(VOICE_FRAME_FLOATS == VOICE_FRAME_HEADER + VOICE_BANDS * VOICE_BAND_STRIDE, "VoiceFrame layout");
static_assert(VOICE_BANDS == VOICE_SIDES * VOICE_RINGS, "a band per side and ring");

constexpr float kPi = 3.14159265f;
constexpr float kHalfPi = 1.57079633f;
constexpr float kTwoPi = 6.28318531f;

// ---- Deterministic transcendental (no libm: host == wasm, bit for bit) -------

/** sin(x), |error| < 1e-7 for |x| <= 4π: Cody–Waite reduction to [-π/2, π/2], degree-11 Taylor. */
float vmSin(float x) noexcept {
    constexpr float kInv2Pi = 0.159154943f;
    constexpr float k2PiHi = 6.28125f;                 // few significant bits: k * k2PiHi is exact
    constexpr float k2PiLo = 1.93530717958647692e-3f;  // 2π − k2PiHi
    const float k = std::floor(x * kInv2Pi + 0.5f);
    float r = (x - k * k2PiHi) - k * k2PiLo;
    if (r > kHalfPi) {
        r = kPi - r;
    } else if (r < -kHalfPi) {
        r = -kPi - r;
    }
    const float r2 = r * r;
    float p = -2.50521084e-8f;
    p = p * r2 + 2.75573192e-6f;
    p = p * r2 - 1.98412698e-4f;
    p = p * r2 + 8.33333333e-3f;
    p = p * r2 - 1.66666667e-1f;
    return r + r * r2 * p;
}

float vmCos(float x) noexcept { return vmSin(x + kHalfPi); }

/** tan(x) for x in [0, π/2). */
float vmTan(float x) noexcept { return vmSin(x) / vmCos(x); }

float sat(float x) noexcept { return x < 0.f ? 0.f : (x > 1.f ? 1.f : x); }

// ---- Ranges (voice_abi.def) --------------------------------------------------

struct Range {
    float lo;
    float hi;
};
constexpr Range kHeaderRange[VOICE_FRAME_HEADER] = {
    {0.f, VOICE_FRAME_MAX_DT}, {0.f, 1e6f}, {0.f, 1e6f},   {0.f, 1e4f}, {0.f, 1e4f},
    {-100.f, 1000.f},          {0.f, 1.f},  {0.f, 1000.f},
};
constexpr Range kBandRange[VOICE_BAND_STRIDE] = {
    {0.f, 1.f}, {0.f, 100.f}, {0.f, 100.f}, {0.f, 100.f}, {0.f, 1.f}, {0.f, 100.f}, {-1000.f, 1000.f},
};

enum Header : std::uint8_t { kDt, kDischarge, kDischargeRef, kSplashL, kSplashR, kHeight, kWetShare, kRelSpeed };
enum BandField : std::uint8_t { kCoverage, kDepth, kSpeed, kFroude, kBreaking, kRoughness, kConvergence };

// ---- Voice -------------------------------------------------------------------

/** Filter bank centres (Hz), Qs and loudness normalisation (equal-ish RMS for equal gain). */
constexpr float kBandHz[4] = {260.f, 720.f, 1900.f, 4800.f};
constexpr float kBandQ[4] = {0.9f, 0.9f, 1.f, 0.8f};
constexpr float kBandNorm[4] = {1.f, 0.6f, 0.39f, 0.22f};
/** Ring weights: nearer water is louder. */
constexpr float kRingWeight[4] = {1.f, 0.6f, 0.32f, 0.15f};

constexpr float kTurbulenceScale = 1.6f;
constexpr float kRumbleScale = 7.f;
constexpr float kOutputGain = 0.7f;
/** No frame for this long (s): ramp to silence over kStaleFadeSeconds. */
constexpr float kStaleSeconds = 0.4f;
constexpr float kStaleFadeSeconds = 0.3f;
/** Splash energy to bubbles, and how fast a burst drains (bubbles / s per side). */
constexpr float kSplashBubbles = 36.f;
constexpr float kBurstRate = 700.f;
constexpr float kBurstMax = 64.f;
constexpr float kBubbleFloor = 2e-5f;

/** k-rate parameters, ramped once per sub-block: a float array indexed by KParam (+ side). */
enum KParam : std::uint8_t {
    kGrainRate = 0,    // + side
    kGrainDepth = 2,   // + side
    kBubbleRate = 4,   // + side
    kBubbleScale = 6,  // + side
    kRumbleCutoff = 8,
    kKCount = 9,
};
struct KParams {
    float at[kKCount];
};
constexpr std::size_t kp(KParam p, int side = 0) {
    return static_cast<std::size_t>(p) + static_cast<std::size_t>(side);
}

/**
 * Lane layout of the 8 filter-bank values (both SVFs, their gains):
 *   vector 0 = [L b0, R b0, L b1, R b1], vector 1 = [L b2, R b2, L b3, R b3]
 * so lanes 0 + 2 of the gained sum are the left side and 1 + 3 the right.
 */
constexpr int laneOf(int side, int band) { return (band / 2) * 4 + (band % 2) * 2 + side; }

struct VoiceState {
    float sampleRate;
    float noiseScale;
    uint32_t rng;

    // Turbulence filter bank (TPT state-variable bandpass), lane layout above.
    float svfA1[8], svfA2[8], svfA3[8];
    float svfIc1[8], svfIc2[8];
    float turbGain[8], turbStep[8], turbTarget[8];
    int rampLeft;

    // Rumble: TPT state-variable lowpass, per-sample gain ramp.
    float rumbleIc1, rumbleIc2, rumbleA1, rumbleA2, rumbleA3;
    float rumbleCutoffApplied;
    float rumbleGain, rumbleStep, rumbleTarget;

    KParams kCur, kStep, kTarget;
    int kRampLeft;

    float grainEnv[2];
    float grainDecay;

    // Bubbles, SoA in groups of four; live ones are compacted into [0, bubbleCount).
    float bRe[kMaxBubbles], bIm[kMaxBubbles], bC[kMaxBubbles], bS[kMaxBubbles];
    float bChirpC[kMaxBubbles], bChirpS[kMaxBubbles];
    float bAmp[kMaxBubbles], bDecay[kMaxBubbles], bPanL[kMaxBubbles], bPanR[kMaxBubbles];
    int bubbleCount;
    int bubblesSpawned;
    float spawnDebt[2];
    /** Splash bubbles still to come, the whole ones drained into burstDebt at kBurstRate. */
    float burst[2];
    float burstDebt[2];
    float burstScale[2];

    int samplesSinceFrame;
    bool fed;
    bool fadedOut;

    // Per-sample 4-lane bubble accumulators for one sub-block.
    float accL[kSub * 4], accR[kSub * 4];
};

VoiceState* voiceAt(uintptr_t voice) noexcept { return voice == 0 ? nullptr : reinterpret_cast<VoiceState*>(voice); }

uint32_t nextRandom(VoiceState& v) noexcept {
    uint32_t s = v.rng;
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    v.rng = s;
    return s;
}
/** Uniform in [0, 1). */
float random01(VoiceState& v) noexcept { return static_cast<float>(nextRandom(v) >> 8) * 0x1p-24f; }
/** Uniform in [-1, 1). */
float randomSigned(VoiceState& v) noexcept { return random01(v) * 2.f - 1.f; }

/** TPT SVF coefficients for (fc, Q) at the voice's rate; fc clamped below Nyquist. */
void svfCoefficients(float sampleRate, float fc, float q, float& a1, float& a2, float& a3) noexcept {
    const float f = fc < 0.45f * sampleRate ? fc : 0.45f * sampleRate;
    const float g = vmTan(kPi * f / sampleRate);
    const float k = 1.f / q;
    a1 = 1.f / (1.f + g * (g + k));
    a2 = g * a1;
    a3 = g * a2;
}

void setRumbleCutoff(VoiceState& v, float hz) noexcept {
    svfCoefficients(v.sampleRate, hz, 1.1f, v.rumbleA1, v.rumbleA2, v.rumbleA3);
    v.rumbleCutoffApplied = hz;
}

/** Everything audible to zero; filter states and the noise stream carry on. */
void silence(VoiceState& v) noexcept {
    for (int i = 0; i < 8; ++i) v.turbGain[i] = v.turbStep[i] = v.turbTarget[i] = 0.f;
    v.rampLeft = 0;
    v.rumbleGain = v.rumbleStep = v.rumbleTarget = 0.f;
    v.kStep = KParams{};
    v.kCur = KParams{};
    v.kCur.at[kRumbleCutoff] = v.rumbleCutoffApplied;
    v.kCur.at[kBubbleScale] = v.kCur.at[kBubbleScale + 1] = 1.f;
    v.kTarget = v.kCur;
    v.kRampLeft = 0;
    v.grainEnv[0] = v.grainEnv[1] = 0.f;
    v.bubbleCount = 0;
    v.bubblesSpawned = 0;
    v.spawnDebt[0] = v.spawnDebt[1] = 0.f;
    v.burst[0] = v.burst[1] = 0.f;
    v.burstDebt[0] = v.burstDebt[1] = 0.f;
    v.burstScale[0] = v.burstScale[1] = 1.f;
    v.samplesSinceFrame = 0;
    v.fed = false;
    v.fadedOut = false;
}

/** Ramp every target in `samples` samples (per-sample gains) / sub-blocks (k-rate). */
void startRamp(VoiceState& v, int samples) noexcept {
    const int n = samples < 1 ? 1 : samples;
    const float inv = 1.f / static_cast<float>(n);
    for (int i = 0; i < 8; ++i) v.turbStep[i] = (v.turbTarget[i] - v.turbGain[i]) * inv;
    v.rampLeft = n;
    v.rumbleStep = (v.rumbleTarget - v.rumbleGain) * inv;
    const int blocks = (n + kSub - 1) / kSub;
    const float invBlocks = 1.f / static_cast<float>(blocks);
    for (std::size_t i = 0; i < kKCount; ++i) {
        std::span(v.kStep.at)[i] = (std::span(v.kTarget.at)[i] - std::span(v.kCur.at)[i]) * invBlocks;
    }
    v.kRampLeft = blocks;
}

/** A frame's bands as per-side sums, weighted by ring. */
struct SideSums {
    float energy;      // Σ w · coverage · speed^1.5
    float froudeMass;  // Σ w · coverage · speed^1.5 · Fr
    float cover;       // Σ w · coverage / Σ w
    float breaking;    // Σ w · coverage · breaking
    float rough;       // Σ w · coverage · roughness
    float converge;    // Σ w · coverage · max(convergence, 0)
    float deep;        // Σ w · coverage · depth / Σ w · coverage
};

SideSums sumSide(std::span<const float> frame, int side) noexcept {
    SideSums s{};
    float weights = 0.f;
    float wetWeight = 0.f;
    for (int ring = 0; ring < VOICE_RINGS; ++ring) {
        const int at = VOICE_FRAME_HEADER + (side * VOICE_RINGS + ring) * VOICE_BAND_STRIDE;
        const std::span<const float> band = frame.subspan(static_cast<std::size_t>(at), VOICE_BAND_STRIDE);
        const float w = kRingWeight[ring];
        const float cov = band[kCoverage];
        const float speed = band[kSpeed] < 12.f ? band[kSpeed] : 12.f;
        const float e = w * cov * speed * std::sqrt(speed);
        const float froude = band[kFroude] < 4.f ? band[kFroude] : 4.f;
        s.energy += e;
        s.froudeMass += e * froude;
        s.breaking += w * cov * band[kBreaking];
        s.rough += w * cov * (band[kRoughness] < 1.f ? band[kRoughness] : 1.f);
        const float conv = band[kConvergence] > 0.f ? band[kConvergence] : 0.f;
        s.converge += w * cov * (conv < 10.f ? conv : 10.f);
        s.deep += w * cov * (band[kDepth] < 10.f ? band[kDepth] : 10.f);
        weights += w;
        wetWeight += w * cov;
    }
    s.cover = wetWeight / weights;
    s.deep = wetWeight > 1e-6f ? s.deep / wetWeight : 0.f;
    return s;
}

/** A validated frame → targets, then the ramp over its dt. */
void applyFrame(VoiceState& v, std::span<const float> frame) noexcept {
    const float height = frame[kHeight];
    const bool submerged = height < 0.f;
    const float presence = submerged ? 1.f : 1.f / (1.f + height * 0.4f);
    const float near = sat(frame[kRelSpeed] * 0.2f);
    float agitation = 0.f;

    for (int side = 0; side < VOICE_SIDES; ++side) {
        const SideSums s = sumSide(frame, side);
        const float froude = s.energy > 1e-6f ? s.froudeMass / s.energy : 0.f;
        // Saturating loudness; still water keeps a faint lap where there is any.
        float level = 1.f - sweExpNeg(s.energy * (1.f / 6.f));
        agitation = agitation > level ? agitation : level;
        const float lap = 0.18f * s.cover;
        level = level > lap ? level : lap;
        level *= 0.55f + 0.45f * presence;

        const float sub = sat(1.f - froude);
        const float sup = sat((froude - 1.f) * (1.f / 1.5f));
        const float crit = sat(1.f - std::fabs(froude - 1.f));
        const float rough = sat(s.rough * (1.f / 0.15f));
        const float bright = submerged ? 0.15f : 1.f;
        const float shape[4] = {
            0.55f + 0.45f * sub,
            0.5f + 0.3f * crit + 0.2f * sub,
            (0.15f + 0.45f * crit + 0.4f * sup + 0.3f * rough + 0.25f * near * presence) * bright,
            (0.03f + 0.25f * crit + 0.72f * sup + 0.3f * near * presence) * bright,
        };
        for (int band = 0; band < 4; ++band) {
            v.turbTarget[laneOf(side, band)] = kTurbulenceScale * level * shape[band] * kBandNorm[band];
        }

        // Grains: the babble of tranquil water, smoothed out by rapids.
        const std::span<float, kKCount> target(v.kTarget.at);
        target[kp(kGrainRate, side)] = 6.f + 40.f * sub * s.cover + 120.f * sup;
        target[kp(kGrainDepth, side)] = sat(0.85f * sub + 0.25f * crit) * (s.cover > 0.f ? 1.f : 0.f);
        // Rough shallow water plinks now and then; breaking fronts and water piling up entrain air.
        target[kp(kBubbleRate, side)] =
            (900.f * s.breaking + 60.f * s.converge + 40.f * s.rough) * (0.4f + 0.6f * presence);
        target[kp(kBubbleScale, side)] = 0.8f + 0.6f * sat(s.deep * (1.f / 1.5f)) + 0.4f * sup;

        // A splash entrains a burst of larger bubbles.
        const float splash = frame[side == 0 ? kSplashL : kSplashR];
        if (splash > 0.f) {
            const float more = v.burst[side] + splash * kSplashBubbles;
            v.burst[side] = more < kBurstMax ? more : kBurstMax;
            v.burstScale[side] = 1.6f;
        }
    }

    // Rumble: the routed discharge over the nominal one (∝ √q, saturating), heard where the
    // water is working: a still pool on a big river hums, rapids on it roar.
    const float ref = frame[kDischargeRef] > 1e-3f ? frame[kDischargeRef] : 1e-3f;
    float q = frame[kDischarge] / ref;
    q = q < 8.f ? q : 8.f;
    const float wet = frame[kWetShare];
    v.rumbleTarget = kRumbleScale * 0.35f * sat(std::sqrt(q) * 0.5f) * (0.5f + 0.5f * wet) * (0.3f + 0.7f * agitation) *
                     (submerged ? 1.4f : 1.f);
    v.kTarget.at[kRumbleCutoff] = 45.f + 35.f * sat(q * 0.25f);

    const float dt = frame[kDt] > 1.f / 240.f ? frame[kDt] : 1.f / 240.f;
    startRamp(v, static_cast<int>(dt * v.sampleRate));
    v.samplesSinceFrame = 0;
    v.fed = true;
    v.fadedOut = false;
}

void spawnBubble(VoiceState& v, int side, float scale) noexcept {
    // Every spawn draws the same three numbers, kept or not, so the stream does not depend on the pool.
    const float u = random01(v);
    const float loud = random01(v);
    const float spread = random01(v);
    if (v.bubbleCount >= kMaxBubbles) return;
    // r^-3 power law between the radii: inverse CDF in sqrt and division only.
    constexpr float kInvMin2 = 1.f / (VOICE_BUBBLE_MIN_RADIUS * VOICE_BUBBLE_MIN_RADIUS);
    constexpr float kInvMax2 = 1.f / (VOICE_BUBBLE_MAX_RADIUS * VOICE_BUBBLE_MAX_RADIUS);
    float r = 1.f / std::sqrt(kInvMin2 - u * (kInvMin2 - kInvMax2));
    r *= scale;
    const float f0 = minnaertFrequency(r);
    if (!(f0 < 0.45f * v.sampleRate)) return;
    const float omega = kTwoPi * f0 / v.sampleRate;
    // van den Doel: damping d = 0.043 f0 + 0.0014 f0^1.5 (1/s); the pitch rises at sigma = 0.1 d.
    const float d = 0.043f * f0 + 0.0014f * f0 * std::sqrt(f0);
    const float chirp = static_cast<float>(kSub) * omega * 0.1f * d / v.sampleRate;
    const int i = v.bubbleCount++;
    v.bubblesSpawned += 1;
    const auto k = static_cast<std::size_t>(i);
    const std::span<float> re(v.bRe), im(v.bIm), c(v.bC), s(v.bS), chC(v.bChirpC), chS(v.bChirpS);
    const std::span<float> amp(v.bAmp), decay(v.bDecay), panL(v.bPanL), panR(v.bPanR);
    re[k] = 1.f;
    im[k] = 0.f;
    c[k] = vmCos(omega);
    s[k] = vmSin(omega);
    chC[k] = vmCos(chirp);
    chS[k] = vmSin(chirp);
    decay[k] = sweExpNeg(d / v.sampleRate);
    amp[k] = 0.11f * std::sqrt(r * 1e3f) * (0.6f + 0.8f * loud);
    // Constant-power pan inside the bubble's side.
    const float x = (0.15f + 0.85f * spread) * (side == 0 ? -1.f : 1.f);
    const float theta = (x + 1.f) * (kPi * 0.25f);
    panL[k] = vmCos(theta);
    panR[k] = vmSin(theta);
}

/** Drop bubbles that have rung out; keep the live ones packed at the front. */
void compactBubbles(VoiceState& v) noexcept {
    const std::span<float> amp(v.bAmp);
    int out = 0;
    for (int i = 0; i < v.bubbleCount; ++i) {
        if (!(amp[static_cast<std::size_t>(i)] > kBubbleFloor)) continue;
        if (out != i) {
            const auto a = static_cast<std::size_t>(out);
            const auto b = static_cast<std::size_t>(i);
            for (float* plane : {v.bRe, v.bIm, v.bC, v.bS, v.bChirpC, v.bChirpS, v.bAmp, v.bDecay, v.bPanL, v.bPanR}) {
                const std::span<float> p(plane, kMaxBubbles);
                p[a] = p[b];
            }
        }
        ++out;
    }
    // The tail of the last group stays silent: amplitude 0, no NaN from stale state.
    for (int i = out; i < ((out + 3) & ~3); ++i) {
        const auto k = static_cast<std::size_t>(i);
        amp[k] = 0.f;
        const std::span<float> re(v.bRe), im(v.bIm), c(v.bC), s(v.bS), chC(v.bChirpC), chS(v.bChirpS);
        re[k] = 1.f;
        im[k] = 0.f;
        c[k] = 1.f;
        s[k] = 0.f;
        chC[k] = 1.f;
        chS[k] = 0.f;
        const std::span<float> decay(v.bDecay), panL(v.bPanL), panR(v.bPanR);
        decay[k] = 0.f;
        panL[k] = panR[k] = 0.f;
    }
    v.bubbleCount = out;
}

/** Advance the k-rate ramp one sub-block. */
void stepKParams(VoiceState& v) noexcept {
    if (v.kRampLeft <= 0) return;
    if (--v.kRampLeft == 0) {
        v.kCur = v.kTarget;
    } else {
        for (std::size_t i = 0; i < kKCount; ++i) std::span(v.kCur.at)[i] += std::span(v.kStep.at)[i];
    }
}

/** No frame for kStaleSeconds: fade to silence (the sim worker stalled, or the run paused). */
void checkStale(VoiceState& v) noexcept {
    if (!v.fed || v.fadedOut) return;
    if (static_cast<float>(v.samplesSinceFrame) < kStaleSeconds * v.sampleRate) return;
    for (float& t : v.turbTarget) t = 0.f;
    v.rumbleTarget = 0.f;
    for (int side = 0; side < 2; ++side) {
        std::span(v.kTarget.at)[kp(kBubbleRate, side)] = 0.f;
        std::span(v.kTarget.at)[kp(kGrainDepth, side)] = 0.f;
    }
    startRamp(v, static_cast<int>(kStaleFadeSeconds * v.sampleRate));
    v.fadedOut = true;
}

/** Soft limiter: tanh's Padé form on [-3, 3], ±1 past it; NaN reads as 0. */
float limit(float x) noexcept {
    if (x >= 3.f) return 1.f;
    if (x <= -3.f) return -1.f;
    if (std::isnan(x)) return 0.f;
    const float x2 = x * x;
    return x * (27.f + x2) / (27.f + 9.f * x2);
}

/** One chunk of n <= kBlock samples into left / right. */
void renderChunk(VoiceState& v, std::span<float> left, std::span<float> right) noexcept {
    const auto n = static_cast<int>(left.size());
    const f32x4 a1x = f32x4_load(&v.svfA1[0]), a1y = f32x4_load(&v.svfA1[4]);
    const f32x4 a2x = f32x4_load(&v.svfA2[0]), a2y = f32x4_load(&v.svfA2[4]);
    const f32x4 a3x = f32x4_load(&v.svfA3[0]), a3y = f32x4_load(&v.svfA3[4]);
    const f32x4 two = f32x4_splat(2.f);
    f32x4 ic1x = f32x4_load(&v.svfIc1[0]), ic1y = f32x4_load(&v.svfIc1[4]);
    f32x4 ic2x = f32x4_load(&v.svfIc2[0]), ic2y = f32x4_load(&v.svfIc2[4]);
    f32x4 gx = f32x4_load(&v.turbGain[0]), gy = f32x4_load(&v.turbGain[4]);
    const std::span<const float, 8> turbTarget(v.turbTarget);

    alignas(16) float noise[4] = {};
    alignas(16) float mixed[4] = {};
    const std::span<const float, kKCount> kCur(v.kCur.at);
    for (int sb = 0; sb < n; sb += kSub) {
        const int m = n - sb < kSub ? n - sb : kSub;
        stepKParams(v);
        if (std::fabs(kCur[kRumbleCutoff] - v.rumbleCutoffApplied) > 0.5f) setRumbleCutoff(v, kCur[kRumbleCutoff]);

        // Spawns for this sub-block: the steady rate, then any splash burst.
        const float blockSeconds = static_cast<float>(m) / v.sampleRate;
        for (int side = 0; side < 2; ++side) {
            const float scale = kCur[kp(kBubbleScale, side)];
            v.spawnDebt[side] += kCur[kp(kBubbleRate, side)] * blockSeconds;
            int spawns = 0;
            while (v.spawnDebt[side] >= 1.f && spawns < 8) {
                spawnBubble(v, side, scale);
                v.spawnDebt[side] -= 1.f;
                ++spawns;
            }
            if (v.spawnDebt[side] > 8.f) v.spawnDebt[side] = 8.f;
            if (v.burst[side] > 0.f) {
                const float rate = kBurstRate * blockSeconds;
                const float take = rate < v.burst[side] ? rate : v.burst[side];
                v.burst[side] -= take;
                v.burstDebt[side] += take;
                while (v.burstDebt[side] >= 1.f) {
                    spawnBubble(v, side, scale * v.burstScale[side]);
                    v.burstDebt[side] -= 1.f;
                }
                if (v.burst[side] <= 0.f) v.burstDebt[side] = 0.f;
            }
        }

        // Grain onsets as a per-sample probability, as 24-bit thresholds.
        const float pL = sat(kCur[kp(kGrainRate, 0)] / v.sampleRate) * 16777216.f;
        const float pR = sat(kCur[kp(kGrainRate, 1)] / v.sampleRate) * 16777216.f;
        const float depthL = kCur[kp(kGrainDepth, 0)];
        const float depthR = kCur[kp(kGrainDepth, 1)];

        for (int i = sb; i < sb + m; ++i) {
            const auto k = static_cast<std::size_t>(i);
            const float nl = randomSigned(v) * v.noiseScale;
            const float nr = randomSigned(v) * v.noiseScale;
            const float nb = randomSigned(v) * v.noiseScale;
            noise[0] = nl;
            noise[1] = nr;
            noise[2] = nl;
            noise[3] = nr;
            const f32x4 x = f32x4_load(noise);
            // TPT SVF, both vectors: v3 = x − ic2; v1 = a1·ic1 + a2·v3; v2 = ic2 + a2·ic1 + a3·v3.
            const f32x4 v3x = f32x4_sub(x, ic2x), v3y = f32x4_sub(x, ic2y);
            const f32x4 v1x = f32x4_add(f32x4_mul(a1x, ic1x), f32x4_mul(a2x, v3x));
            const f32x4 v1y = f32x4_add(f32x4_mul(a1y, ic1y), f32x4_mul(a2y, v3y));
            const f32x4 v2x = f32x4_add(f32x4_add(ic2x, f32x4_mul(a2x, ic1x)), f32x4_mul(a3x, v3x));
            const f32x4 v2y = f32x4_add(f32x4_add(ic2y, f32x4_mul(a2y, ic1y)), f32x4_mul(a3y, v3y));
            ic1x = f32x4_sub(f32x4_mul(two, v1x), ic1x);
            ic1y = f32x4_sub(f32x4_mul(two, v1y), ic1y);
            ic2x = f32x4_sub(f32x4_mul(two, v2x), ic2x);
            ic2y = f32x4_sub(f32x4_mul(two, v2y), ic2y);

            if (v.rampLeft > 0) {
                if (--v.rampLeft == 0) {
                    gx = f32x4_load(&turbTarget[0]);
                    gy = f32x4_load(&turbTarget[4]);
                    v.rumbleGain = v.rumbleTarget;
                } else {
                    gx = f32x4_add(gx, f32x4_load(&v.turbStep[0]));
                    gy = f32x4_add(gy, f32x4_load(&v.turbStep[4]));
                    v.rumbleGain += v.rumbleStep;
                }
            }
            f32x4_store(mixed, f32x4_add(f32x4_mul(v1x, gx), f32x4_mul(v1y, gy)));
            float turbL = mixed[0] + mixed[2];
            float turbR = mixed[1] + mixed[3];

            // Grains: decaying envelopes, kicked at random onsets.
            v.grainEnv[0] *= v.grainDecay;
            v.grainEnv[1] *= v.grainDecay;
            if (v.grainEnv[0] < 1e-6f) v.grainEnv[0] = 0.f;
            if (v.grainEnv[1] < 1e-6f) v.grainEnv[1] = 0.f;
            if (static_cast<float>(nextRandom(v) >> 8) < pL) v.grainEnv[0] += 0.5f + 0.7f * random01(v);
            if (static_cast<float>(nextRandom(v) >> 8) < pR) v.grainEnv[1] += 0.5f + 0.7f * random01(v);
            const float envL = v.grainEnv[0] < 1.6f ? v.grainEnv[0] : 1.6f;
            const float envR = v.grainEnv[1] < 1.6f ? v.grainEnv[1] : 1.6f;
            turbL *= (1.f - depthL) + depthL * envL;
            turbR *= (1.f - depthR) + depthR * envR;

            // Rumble: lowpass of its own noise.
            const float r3 = nb - v.rumbleIc2;
            const float r1 = v.rumbleA1 * v.rumbleIc1 + v.rumbleA2 * r3;
            const float r2 = v.rumbleIc2 + v.rumbleA2 * v.rumbleIc1 + v.rumbleA3 * r3;
            v.rumbleIc1 = 2.f * r1 - v.rumbleIc1;
            v.rumbleIc2 = 2.f * r2 - v.rumbleIc2;
            const float rumble = r2 * v.rumbleGain;

            left[k] = turbL + 0.25f * turbR + rumble;
            right[k] = turbR + 0.25f * turbL + rumble;
        }

        // Bubbles: chirp once per sub-block, then ring through it.
        const int groups = (v.bubbleCount + 3) / 4;
        if (groups > 0) {
            std::memset(v.accL, 0, sizeof v.accL);
            std::memset(v.accR, 0, sizeof v.accR);
            for (int g = 0; g < groups; ++g) {
                const int o = g * 4;
                f32x4 c = f32x4_load(&v.bC[o]), s = f32x4_load(&v.bS[o]);
                const f32x4 chC = f32x4_load(&v.bChirpC[o]), chS = f32x4_load(&v.bChirpS[o]);
                const f32x4 cNext = f32x4_sub(f32x4_mul(c, chC), f32x4_mul(s, chS));
                s = f32x4_add(f32x4_mul(c, chS), f32x4_mul(s, chC));
                c = cNext;
                f32x4 re = f32x4_load(&v.bRe[o]), im = f32x4_load(&v.bIm[o]);
                f32x4 amp = f32x4_load(&v.bAmp[o]);
                const f32x4 decay = f32x4_load(&v.bDecay[o]);
                const f32x4 panL = f32x4_load(&v.bPanL[o]), panR = f32x4_load(&v.bPanR[o]);
                for (int i = 0; i < m; ++i) {
                    const f32x4 reNext = f32x4_sub(f32x4_mul(re, c), f32x4_mul(im, s));
                    im = f32x4_add(f32x4_mul(re, s), f32x4_mul(im, c));
                    re = reNext;
                    amp = f32x4_mul(amp, decay);
                    const f32x4 out = f32x4_mul(amp, im);
                    const std::size_t lane = static_cast<std::size_t>(i) * 4u;
                    float* aL = &v.accL[lane];
                    float* aR = &v.accR[lane];
                    f32x4_store(aL, f32x4_add(f32x4_load(aL), f32x4_mul(out, panL)));
                    f32x4_store(aR, f32x4_add(f32x4_load(aR), f32x4_mul(out, panR)));
                }
                f32x4_store(&v.bC[o], c);
                f32x4_store(&v.bS[o], s);
                f32x4_store(&v.bRe[o], re);
                f32x4_store(&v.bIm[o], im);
                f32x4_store(&v.bAmp[o], amp);
            }
            const std::span<const float> accL(v.accL), accR(v.accR);
            for (int i = 0; i < m; ++i) {
                const std::size_t a = static_cast<std::size_t>(i) * 4u;
                const std::size_t k = static_cast<std::size_t>(sb) + static_cast<std::size_t>(i);
                left[k] += (accL[a] + accL[a + 1]) + (accL[a + 2] + accL[a + 3]);
                right[k] += (accR[a] + accR[a + 1]) + (accR[a + 2] + accR[a + 3]);
            }
        }
    }

    f32x4_store(&v.svfIc1[0], ic1x);
    f32x4_store(&v.svfIc1[4], ic1y);
    f32x4_store(&v.svfIc2[0], ic2x);
    f32x4_store(&v.svfIc2[4], ic2y);
    f32x4_store(&v.turbGain[0], gx);
    f32x4_store(&v.turbGain[4], gy);
    compactBubbles(v);

    for (int i = 0; i < n; ++i) {
        const auto k = static_cast<std::size_t>(i);
        left[k] = limit(left[k] * kOutputGain);
        right[k] = limit(right[k] * kOutputGain);
    }
    v.samplesSinceFrame += n;
    checkStale(v);
}

}  // namespace

float minnaertFrequency(float radius) noexcept {
    // f0 = sqrt(3 γ p0 / ρ) / (2π r), γ = 1.4, p0 = 101325 Pa, ρ = 1000 kg/m³: 3.2833 / r.
    constexpr float kMinnaert = 3.28326f;
    return kMinnaert / radius;
}

VoiceProbe probeVoice(uintptr_t voice) noexcept {
    VoiceProbe p{};
    const VoiceState* v = voiceAt(voice);
    if (v == nullptr) return p;
    for (int side = 0; side < 2; ++side) {
        for (int band = 0; band < 4; ++band) {
            p.turbulence[side * 4 + band] = v->turbGain[laneOf(side, band)];
        }
        const std::span<const float, kKCount> k(v->kCur.at);
        p.bubbleRate[side] = k[kp(kBubbleRate, side)];
        p.grainRate[side] = k[kp(kGrainRate, side)];
        p.grainDepth[side] = k[kp(kGrainDepth, side)];
    }
    p.rumbleGain = v->rumbleGain;
    p.rumbleCutoffHz = v->rumbleCutoffApplied;
    p.activeBubbles = v->bubbleCount;
    p.bubblesSpawned = v->bubblesSpawned;
    return p;
}

uintptr_t createVoice(float sampleRate, uint32_t seed) {
    if (!(sampleRate >= VOICE_MIN_SAMPLE_RATE && sampleRate <= VOICE_MAX_SAMPLE_RATE)) return 0;
    void* block = std::calloc(1, sizeof(VoiceState));
    if (block == nullptr) return 0;
    auto* v = static_cast<VoiceState*>(block);
    v->sampleRate = sampleRate;
    v->noiseScale = std::sqrt(sampleRate / 48000.f);
    v->rng = seed != 0 ? seed : 0x9e3779b9u;
    for (int side = 0; side < 2; ++side) {
        for (int band = 0; band < 4; ++band) {
            const int lane = laneOf(side, band);
            svfCoefficients(sampleRate, kBandHz[band], kBandQ[band], v->svfA1[lane], v->svfA2[lane], v->svfA3[lane]);
        }
    }
    setRumbleCutoff(*v, 45.f);
    // Grain envelope time constant: 28 ms.
    v->grainDecay = sweExpNeg(1.f / (0.028f * sampleRate));
    silence(*v);
    compactBubbles(*v);
    return reinterpret_cast<uintptr_t>(block);
}

void destroyVoice(uintptr_t voice) { std::free(voiceAt(voice)); }

uintptr_t allocateVoiceBuffer(int count) {
    if (count < 1 || count > VOICE_MAX_RENDER_FRAMES) return 0;
    return reinterpret_cast<uintptr_t>(std::calloc(static_cast<std::size_t>(count), sizeof(float)));
}

void freeVoiceBuffer(uintptr_t ptr) {
    if (ptr != 0) std::free(reinterpret_cast<void*>(ptr));
}

int pushVoiceFrame(uintptr_t voice, uintptr_t framePtr) {
    VoiceState* v = voiceAt(voice);
    const std::span<const float> frame = heapSpan<const float>(framePtr, VOICE_FRAME_FLOATS);
    if (v == nullptr || frame.empty()) return WS_REJECTED;
    bool outside = false;
    for (std::size_t i = 0; i < frame.size(); ++i) {
        const float x = frame[i];
        if (!std::isfinite(x)) return WS_REJECTED;
        const Range r = i < VOICE_FRAME_HEADER
                            ? std::span<const Range>(kHeaderRange)[i]
                            : std::span<const Range>(kBandRange)[(i - VOICE_FRAME_HEADER) % VOICE_BAND_STRIDE];
        if (x < r.lo || x > r.hi) outside = true;
    }
    if (outside) return WS_BAD_ARG;
    applyFrame(*v, frame);
    return WS_OK;
}

int renderVoice(uintptr_t voice, uintptr_t leftPtr, uintptr_t rightPtr, int frames) {
    VoiceState* v = voiceAt(voice);
    if (v == nullptr || frames < 0) return WS_REJECTED;
    if (frames > VOICE_MAX_RENDER_FRAMES) return WS_BAD_ARG;
    if (frames == 0) return WS_OK;
    const auto count = static_cast<std::size_t>(frames);
    const std::span<float> left = heapSpan<float>(leftPtr, count);
    const std::span<float> right = heapSpan<float>(rightPtr, count);
    if (left.empty() || right.empty()) return WS_REJECTED;
    for (std::size_t at = 0; at < count; at += kBlock) {
        const std::size_t n = count - at < static_cast<std::size_t>(kBlock) ? count - at : kBlock;
        renderChunk(*v, left.subspan(at, n), right.subspan(at, n));
    }
    return WS_OK;
}

int resetVoice(uintptr_t voice) {
    VoiceState* v = voiceAt(voice);
    if (v == nullptr) return WS_REJECTED;
    silence(*v);
    compactBubbles(*v);
    return WS_OK;
}
