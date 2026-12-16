/**
 * host_smoke.cpp — Catch2-free host assert runner for watershed_compute.
 *
 * Covers buoyancy, one calculateWaterForce fixture (same numbers as
 * waterForceParity.test.ts), and the nonlinear SWE contract: CFL clamp,
 * uniform-flow preservation, lake-at-rest well-balancing over a bed bump,
 * wetting/drying, a 1D dam-break slice, and a sampled U-channel bed of the
 * shape src/systems/water/bathymetrySampler.ts rasterizes (#374 Phase 2).
 * Also channel routing (routing.cpp): a step release reaches a downstream
 * segment only after the routed lag, volume is conserved, and the routed
 * upstream edge (stepShallowWaterInflow) keeps lake-at-rest at the reference
 * discharge. And the bit-exact digests of native_digest.h.
 * Host only (no Emscripten headers).
 *
 *   cmake -S emscripten -B emscripten/build-host
 *   cmake --build emscripten/build-host
 *   ./emscripten/build-host/watershed_host_smoke
 */

#include "chores.h"
#include "forces.h"
#include "native_digest.h"
#include "swe.h"
#include "particles.h"
#include "routing.h"
#include "river_voice.h"
#include "voice_digest.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <span>
#include <cstdint>
#include <cstring>
#include <algorithm>
#include <array>
#include <limits>
#include <vector>

namespace {

int g_failures = 0;

void check(bool ok, const char* label) {
    if (!ok) {
        std::fprintf(stderr, "FAIL  %s\n", label);
        ++g_failures;
    }
}

/** A particle seed's address: the waterfall exports' out-pointer (ABI 18). */
uintptr_t seedAt(uint32_t& seed) { return reinterpret_cast<uintptr_t>(&seed); }

/** A probe the entry point must refuse (WS_REJECTED: nothing written). */
void requireRejected(int status, const char* label) {
    if (status != WS_REJECTED) {
        std::fprintf(stderr, "FAIL  %s returned status %d, expected WS_REJECTED\n", label, status);
        ++g_failures;
    }
}

/** A call the scenario expects to succeed: anything but WS_OK is a failure (#575 [[nodiscard]]). */
void requireOk(int status, const char* label) {
    if (status != WS_OK) {
        std::fprintf(stderr, "FAIL  %s returned status %d\n", label, status);
        ++g_failures;
    }
}

void checkClose(float actual, float expected, float relEps, const char* label) {
    const float tol = std::max(std::abs(expected) * relEps, 1e-4f);
    if (std::abs(actual - expected) > tol) {
        std::fprintf(stderr, "FAIL  %s: expected %g, got %g (tol %g)\n", label, static_cast<double>(expected),
                     static_cast<double>(actual), static_cast<double>(tol));
        ++g_failures;
    }
}

/**
 * Dry-front mass drift (#575 D). The CFL scan bounds the step by |v| + c
 * while an HLL dry front runs at |v| + 2c (swe.cpp hllFlux), and the update's
 * max(0, d) clamp creates whatever mass a face flux would have taken below
 * zero. This measures both on two closed basins — a rim of dry bank all round,
 * so the transmissive edges carry nothing out and any volume change is mass
 * the clamp created (plus float rounding): a dam break onto a dry bed, and a
 * basin sloshing up and down a beach. 10,000 steps of 1/60 s each.
 */
struct DryFrontDrift {
    double drift = 0.0;        // (V_end − V_0) / V_0
    double worstDrift = 0.0;   // max |V_t − V_0| / V_0 over the run
    float largestClamp = 0.f;  // largest depth one clamp added to one cell (m)
    double dryCut = 0.0;       // volume the dry pin discarded, / V_0
};

template <typename Bed, typename Eta>
DryFrontDrift dryFrontRun(int W, int Z, float dx, float H, float dt, Bed bed, Eta eta) {
    const auto n = static_cast<std::size_t>(W) * static_cast<std::size_t>(Z);
    std::vector<float> h(n), u(n, 0.f), w(n, 0.f), b(n);
    for (int z = 0; z < Z; ++z) {
        for (int x = 0; x < W; ++x) {
            const std::size_t i =
                static_cast<std::size_t>(z) * static_cast<std::size_t>(W) + static_cast<std::size_t>(x);
            const bool rim = x < 2 || z < 2 || x >= W - 2 || z >= Z - 2;
            b[i] = rim ? H + 2.f : bed(x);
            // η where the surface stands above the bed, else the dry pin (b − H).
            h[i] = std::max(eta(x), b[i] - H);
        }
    }
    const auto volume = [&]() {
        double v = 0.0;
        for (std::size_t i = 0; i < n; ++i) v += static_cast<double>(std::max(0.f, H + h[i] - b[i]));
        return v * static_cast<double>(dx) * static_cast<double>(dx);
    };
    const auto P = [](std::vector<float>& v) { return reinterpret_cast<uintptr_t>(v.data()); };
    reserveShallowWaterScratch(W, Z);
    (void)sweTakeLargestDepthClamp();
    (void)sweTakeDryCutDepth();
    const double v0 = volume();
    DryFrontDrift r;
    for (int step = 0; step < 10000; ++step) {
        const float done = stepShallowWater(P(h), P(u), P(w), P(b), W, Z, dt, 9.80665f, dx, H);
        check(done == dt, "dry-front probe: every step integrates its whole dt");
        r.worstDrift = std::max(r.worstDrift, std::abs(volume() - v0) / v0);
    }
    r.drift = (volume() - v0) / v0;
    r.largestClamp = sweTakeLargestDepthClamp();
    r.dryCut = sweTakeDryCutDepth() * static_cast<double>(dx) * static_cast<double>(dx) / v0;
    return r;
}

}  // namespace

int main() {
    // 1. Archimedes buoyancy
    const float buoyancy = computeBuoyancy(1.f, 1000.f, 9.80665f);
    checkClose(buoyancy, 9806.65f, 1e-5f, "computeBuoyancy(1, 1000, 9.80665)");

    // 2. calculateWaterForce — first committed fixture
    //    "raft fully submerged, straight downstream flow"
    const WaterForceResult force = calculateWaterForce(0.f, 0.2f, -10.f, 0.2f, 0.f, -1.4f, 0.f, -1.f, 4.5f, 0.5f, 150.f,
                                                       1.2f, 0.47f, 1.05f, 0.7f, 12.5f, 0.f, 2.4f);
    checkClose(force.forceX, -239.3792f, 1e-3f, "fixture0.forceX");
    checkClose(force.forceY, 11253.1309f, 1e-3f, "fixture0.forceY");
    checkClose(force.forceZ, -1773.6646f, 1e-3f, "fixture0.forceZ");
    checkClose(force.buoyancy, 11767.98f, 1e-3f, "fixture0.buoyancy");
    checkClose(force.submergedRatio, 1.f, 1e-3f, "fixture0.submergedRatio");

    // ------------------------------------------------------------------
    // 3. Nonlinear SWE contract
    //
    //    Field convention (ABI 6): h is the free-surface PERTURBATION eta,
    //    b is bed elevation above the floor datum, total depth = H + eta - b.
    // ------------------------------------------------------------------
    constexpr int kWidth = 32;
    constexpr int kHeight = 24;
    constexpr float kDx = 0.75f;
    constexpr float kG = 9.80665f;
    constexpr float kH = 1.f;
    constexpr float kDt = 1.f;  // well above CFL
    constexpr auto n = static_cast<std::size_t>(kWidth * kHeight);

    auto stepFlat = [&](std::vector<float>& h, std::vector<float>& u, std::vector<float>& w, float dt) {
        return stepShallowWater(reinterpret_cast<uintptr_t>(h.data()), reinterpret_cast<uintptr_t>(u.data()),
                                reinterpret_cast<uintptr_t>(w.data()),
                                0,  // flat bed
                                kWidth, kHeight, dt, kG, kDx, kH);
    };
    auto stepBed = [&](std::vector<float>& h, std::vector<float>& u, std::vector<float>& w, std::vector<float>& b,
                       float dt) {
        (void)stepShallowWater(reinterpret_cast<uintptr_t>(h.data()), reinterpret_cast<uintptr_t>(u.data()),
                               reinterpret_cast<uintptr_t>(w.data()), reinterpret_cast<uintptr_t>(b.data()), kWidth,
                               kHeight, dt, kG, kDx, kH);
    };

    // 3a. Uniform flow over a flat bed: fluxes are identical at every face, so
    //     the only surviving effect is CFL sub-stepping + damping. kDt is far
    //     above 4 CFL steps, so the sub-step cap is hit and the step reports
    //     the time it did integrate (#533).
    {
        std::vector<float> h(n, 0.f);
        std::vector<float> u(n, 1.f);
        std::vector<float> w(n, 1.f);

        // Mirror the solver's sub-step rule so the fixture stays honest if it changes.
        float vel = 1.f;
        float integrated = 0.f;
        float remaining = kDt;
        for (int k = 0; k < 4 && remaining > 0.f; ++k) {
            const float maxWaveSpeed = std::sqrt(2.f * vel * vel) + std::sqrt(kG * kH);
            const float safeDt = std::min(remaining, 0.4f * kDx / maxWaveSpeed);
            vel *= std::exp(-safeDt * DAMPING_COEFF);
            integrated += safeDt;
            remaining -= safeDt;
        }
        check(remaining > 0.f, "fixture dt exceeds 4 CFL steps so the sub-step cap is exercised");

        const float consumed = stepFlat(h, u, w, kDt);

        checkClose(consumed, integrated, 1e-5f, "uniform flow: the step returns the 4 sub-steps it integrated");
        check(consumed < kDt, "uniform flow: a capped step says it integrated less than asked");
        checkClose(u[n / 2], vel, 1e-5f, "uniform flow: u damped only, exp(-k dt) per sub-step");
        checkClose(w[n / 2], vel, 1e-5f, "uniform flow: w damped only, exp(-k dt) per sub-step");
        checkClose(h[n / 2], 0.f, 1e-4f, "uniform flow: surface stays flat");
        check(std::abs(u[n / 2]) > 0.5f, "CFL clamp must not use unclamped dt (would zero velocities)");
    }

    // 3a'. Sub-cycling (#533): a dt above the CFL limit but within 4 sub-steps
    //      is integrated exactly — the return value is dt itself, and the
    //      result equals stepping the CFL limit by hand, re-lifting between.
    {
        const float cflDt = 0.4f * kDx / (std::sqrt(2.f) + std::sqrt(kG * kH));
        const float dt = 2.5f * cflDt;
        std::vector<float> h(n, 0.f);
        std::vector<float> u(n, 1.f);
        std::vector<float> w(n, 1.f);
        for (int z = 0; z < kHeight; ++z) h[static_cast<std::size_t>(z * kWidth + kWidth / 2)] = 0.05f;
        std::vector<float> h2 = h, u2 = u, w2 = w;
        const float consumed = stepFlat(h, u, w, dt);
        check(consumed == dt, "sub-cycle: dt within 4 CFL steps is integrated exactly (returns dt)");

        float remaining = dt;
        float byHand = 0.f;
        for (int k = 0; k < 4 && remaining > 0.f; ++k) {
            // Hand back whatever a call did not integrate, as sweHost.ts does.
            const float got = stepFlat(h2, u2, w2, remaining);
            byHand += got;
            remaining -= got;
        }
        check(remaining == 0.f, "sub-cycle: a remainder handed back integrates to zero");
        checkClose(byHand, dt, 1e-6f, "sub-cycle: the pieces sum to dt");

        // The damping is frame-rate exact: N sub-steps of dt/N damp like dt.
        float prod = 1.f;
        for (int k = 0; k < 8; ++k) prod *= sweExpNeg(0.125f * DAMPING_COEFF);
        checkClose(prod, sweExpNeg(DAMPING_COEFF), 1e-6f, "damp: 8 x exp(-k dt/8) == exp(-k dt)");
    }

    // 3a''. sweExpNeg (#533): in (0, 1] for every x, monotone, and within
    //       2e-7 of exp(-x) — the old 1 - k dt went negative for a barely-wet
    //       grid (safeDt ~ 25 s at dx 2, damp -1.5).
    {
        bool inRange = true;
        bool monotone = true;
        float worst = 0.f;
        float prev = 1.f;
        for (int k = 0; k <= 200000; ++k) {
            const float x = static_cast<float>(k) * 0.0005f;  // [0, 100]
            const float e = sweExpNeg(x);
            inRange = inRange && e > 0.f && e <= 1.f;
            monotone = monotone && e <= prev;
            prev = e;
            const double ref = std::exp(-static_cast<double>(std::min(x, 87.f)));
            worst = std::max(worst, static_cast<float>(std::abs(static_cast<double>(e) - ref) / ref));
        }
        check(inRange, "sweExpNeg: always in (0, 1]");
        check(monotone, "sweExpNeg: non-increasing");
        check(worst < 2e-7f, "sweExpNeg: within 2e-7 relative of exp(-x)");
        check(sweExpNeg(0.f) == 1.f && sweExpNeg(-3.f) == 1.f &&
                  sweExpNeg(std::numeric_limits<float>::quiet_NaN()) == 1.f &&
                  sweExpNeg(std::numeric_limits<float>::infinity()) > 0.f,
              "sweExpNeg: x <= 0 and NaN are 1, +inf is the smallest factor, not 0");
        // The issue's case: one cell at depth ~1e-4 over dx = 2 → safeDt ≈ 25 s.
        check(sweExpNeg(25.f * DAMPING_COEFF) > 0.f, "sweExpNeg: a 25 s barely-wet step damps, never flips sign");
    }

    // 3b. Lake at rest over a bed bump — the well-balanced property.
    //     A flat free surface over varying bathymetry must generate no current.
    //     The pre-ABI-6 linearised stepper could not express this at all: it had
    //     no bed term, so every bump was invisible to it.
    {
        std::vector<float> h(n, 0.f);
        std::vector<float> u(n, 0.f);
        std::vector<float> w(n, 0.f);
        std::vector<float> b(n, 0.f);

        // Smooth bed bump rising to 60% of the still-water depth, plus a
        // channel-shaped bank profile so both axes are exercised.
        for (int z = 0; z < kHeight; ++z) {
            for (int x = 0; x < kWidth; ++x) {
                const float fx = static_cast<float>(x - kWidth / 2) / 6.f;
                const float fz = static_cast<float>(z - kHeight / 2) / 5.f;
                b[static_cast<std::size_t>(z * kWidth + x)] = 0.6f * kH * std::exp(-(fx * fx + fz * fz));
            }
        }

        float maxVel = 0.f;
        float maxSurfaceDrift = 0.f;
        for (int step = 0; step < 50; ++step) {
            stepBed(h, u, w, b, 0.01f);
            for (std::size_t i = 0; i < n; ++i) {
                // Only wet cells carry a meaningful surface; dry ones are pinned
                // to the bed by construction.
                if (kH + h[i] - b[i] <= 1e-4f) continue;
                maxVel = std::max(maxVel, std::max(std::abs(u[i]), std::abs(w[i])));
                maxSurfaceDrift = std::max(maxSurfaceDrift, std::abs(h[i]));
            }
        }

        // Documented epsilon: well-balancing holds to float round-off, not to
        // an eyeballed tolerance. 1e-5 m/s over 50 steps is ~4 orders of
        // magnitude below the ~0.1 m/s a real disturbance produces.
        check(maxVel < 1e-5f, "lake at rest over a bump generates no current");
        check(maxSurfaceDrift < 1e-5f, "lake at rest over a bump keeps a flat surface");
    }

    // 3c. Wetting/drying — a bank above the free surface stays dry, and stays
    //     dry after a disturbance passes next to it.
    {
        std::vector<float> h(n, 0.f);
        std::vector<float> u(n, 0.f);
        std::vector<float> w(n, 0.f);
        std::vector<float> b(n, 0.f);

        // Left three columns are a bank standing well above the water line.
        const float bankHeight = kH * 1.5f;
        for (int z = 0; z < kHeight; ++z) {
            for (int x = 0; x < 3; ++x) {
                b[static_cast<std::size_t>(z * kWidth + x)] = bankHeight;
            }
        }
        // Disturbance in mid-channel that will run at the bank.
        h[static_cast<std::size_t>((kHeight / 2) * kWidth + 10)] = 0.5f;

        for (int step = 0; step < 40; ++step) {
            stepBed(h, u, w, b, 0.01f);
        }

        for (int z = 0; z < kHeight; ++z) {
            for (int x = 0; x < 3; ++x) {
                const std::size_t i = static_cast<std::size_t>(z * kWidth + x);
                const float depth = kH + h[i] - b[i];
                check(depth <= 1e-4f, "bank cell stays dry");
                check(u[i] == 0.f && w[i] == 0.f, "dry bank carries no velocity");
            }
        }
    }

    // 3d. 1D dam break: deep left, shallow right, flat bed. The front must move
    //     downstream and interior mass must be conserved while the wave is away
    //     from the transmissive boundaries.
    {
        std::vector<float> h(n, 0.f);
        std::vector<float> u(n, 0.f);
        std::vector<float> w(n, 0.f);

        const int dam = kWidth / 2;
        for (int z = 0; z < kHeight; ++z) {
            for (int x = 0; x < dam; ++x) {
                h[static_cast<std::size_t>(z * kWidth + x)] = 0.5f;  // depth 1.5
            }
        }

        auto totalDepth = [&]() {
            double sum = 0.0;
            for (std::size_t i = 0; i < n; ++i) sum += static_cast<double>(kH + h[i]);
            return sum;
        };
        const double massBefore = totalDepth();

        // Few enough steps that the front stays well inside the domain.
        for (int step = 0; step < 12; ++step) {
            stepFlat(h, u, w, 0.004f);
        }
        const double massAfter = totalDepth();

        const int probeRow = kHeight / 2;
        auto at = [&](int x) { return static_cast<std::size_t>(probeRow * kWidth + x); };

        check(std::abs(massAfter - massBefore) / massBefore < 1e-5, "dam break conserves interior mass");
        check(h[at(dam)] > 1e-3f, "dam break wets the cell just downstream");
        check(h[at(dam - 1)] < 0.5f, "dam break draws down the reservoir side");
        check(u[at(dam)] > 0.f, "dam break drives flow downstream (+x)");
        check(std::abs(h[at(0)]) < 1e-3f || h[at(0)] > 0.4f, "far upstream is still undisturbed this early");
        check(std::abs(w[at(dam)]) < 1e-6f, "1D dam break generates no transverse velocity");
    }

    // 3e. Sampled canyon U-channel (#374 Phase 2). The TS bathymetry sampler
    //      writes exactly this shape into `b`: a wet thalweg a couple of cells
    //      wide flanked by banks standing well above the free surface. The bed
    //      must hold the water in the channel and stay well-balanced there.
    {
        std::vector<float> h(n, 0.f);
        std::vector<float> u(n, 0.f);
        std::vector<float> w(n, 0.f);
        std::vector<float> b(n, 0.f);

        // Channel runs along +z (downstream), centred on the middle column.
        const int centre = kWidth / 2;
        const int halfChannel = 4;
        const float bankBed = kH + 2.f;  // BATHYMETRY_DRY_BED
        for (int z = 0; z < kHeight; ++z) {
            for (int x = 0; x < kWidth; ++x) {
                const int offset = std::abs(x - centre);
                const std::size_t i = static_cast<std::size_t>(z * kWidth + x);
                if (offset > halfChannel) {
                    b[i] = bankBed;
                } else {
                    // Gently shoaling U-profile: flat thalweg, rising to the bank.
                    const float r = static_cast<float>(offset) / static_cast<float>(halfChannel);
                    b[i] = 0.9f * kH * r * r;
                }
            }
        }

        auto isChannel = [&](int x) { return std::abs(x - centre) <= halfChannel; };

        float maxVel = 0.f;
        float maxSurfaceDrift = 0.f;
        for (int step = 0; step < 60; ++step) {
            stepBed(h, u, w, b, 0.01f);
            for (int z = 0; z < kHeight; ++z) {
                for (int x = 0; x < kWidth; ++x) {
                    const std::size_t i = static_cast<std::size_t>(z * kWidth + x);
                    if (kH + h[i] - b[i] <= 1e-4f) continue;
                    maxVel = std::max(maxVel, std::max(std::abs(u[i]), std::abs(w[i])));
                    maxSurfaceDrift = std::max(maxSurfaceDrift, std::abs(h[i]));
                }
            }
        }

        // Same documented epsilon as 3b: a sampled canyon must not invent a
        // current out of its own bathymetry.
        check(maxVel < 1e-5f, "sampled U-channel at rest generates no current");
        check(maxSurfaceDrift < 1e-5f, "sampled U-channel at rest keeps a flat surface");

        for (int z = 0; z < kHeight; ++z) {
            for (int x = 0; x < kWidth; ++x) {
                const std::size_t i = static_cast<std::size_t>(z * kWidth + x);
                const float depth = kH + h[i] - b[i];
                if (isChannel(x)) {
                    check(depth > 1e-3f, "U-channel thalweg stays wet");
                } else {
                    check(depth <= 1e-4f, "U-channel bank stays dry");
                }
            }
        }

        // A splash in the thalweg must not climb out onto the banks.
        h[static_cast<std::size_t>((kHeight / 2) * kWidth + centre)] = 0.4f;
        for (int step = 0; step < 40; ++step) {
            stepBed(h, u, w, b, 0.005f);
        }
        for (int z = 0; z < kHeight; ++z) {
            for (int x = 0; x < kWidth; ++x) {
                if (isChannel(x)) continue;
                const std::size_t i = static_cast<std::size_t>(z * kWidth + x);
                check(kH + h[i] - b[i] <= 1e-4f, "U-channel bank stays dry after a splash");
            }
        }
    }

    // 4. Waterfall SoA — 128 particles, 60 steps, finite, chute AABB
    {
        constexpr int kCap = 128;
        constexpr int kN = 128;
        constexpr float kW = 15.f;
        constexpr float kHgt = 25.f;
        constexpr float kD = 5.f;
        const uintptr_t base = allocateParticleSoA(kCap);
        check(base != 0, "allocateParticleSoA");
        uint32_t seed = 0;
        requireOk(initWaterfallParticles(base, kCap, kN, kW, kHgt, kD, 0.f, 0xC0FFEEu, seedAt(seed)),
                  "initWaterfallParticles");
        for (int step = 0; step < 60; ++step) {
            requireOk(stepWaterfallParticles(base, kCap, kN, 1.f / 60.f, kW, kHgt, kD, seed, seedAt(seed)),
                      "stepWaterfallParticles");
        }
        const float* px = reinterpret_cast<const float*>(base);
        const float* py = px + kCap;
        const float* pz = px + 2 * kCap;
        bool finite = true;
        bool inChute = true;
        for (int i = 0; i < kN; ++i) {
            if (!std::isfinite(px[i]) || !std::isfinite(py[i]) || !std::isfinite(pz[i])) {
                finite = false;
            }
            if (px[i] < -kW * 0.5f - 1e-3f || px[i] > kW * 0.5f + 1e-3f) inChute = false;
            if (py[i] < -1e-3f || py[i] > kHgt + 1e-3f) inChute = false;
            if (pz[i] < -kD * 0.5f - 1e-3f || pz[i] > kD * 0.5f + 1e-3f) inChute = false;
        }
        check(finite, "waterfall particles stay finite");
        check(inChute, "waterfall particles stay in chute AABB");
        freeParticleSoA(base);
    }

    // 5. Inflow pulse vs control hour — eta rises only on the pulsed grid.
    {
        const int w = 8, h = 8, N = w * h;
        std::vector<float> hCtl(N, 0.f), uCtl(N, 0.f), wCtl(N, 0.f), bCtl(N, 0.f);
        std::vector<float> hPulse = hCtl, uPulse = uCtl, wPulse = wCtl, bPulse = bCtl;
        requireOk(applySWEEvent(reinterpret_cast<uintptr_t>(hPulse.data()), reinterpret_cast<uintptr_t>(uPulse.data()),
                                reinterpret_cast<uintptr_t>(wPulse.data()), reinterpret_cast<uintptr_t>(bPulse.data()),
                                w, h, 1.f, 0.f, 0.f, 1.2f, 0, 3.5f, 3.5f, 4.f, 8.f, 0.05f),
                  "applySWEEvent");
        float maxCtl = 0.f, maxPulse = 0.f;
        for (std::size_t i = 0; i < N; ++i) {
            maxCtl = std::max(maxCtl, std::abs(hCtl[i]));
            maxPulse = std::max(maxPulse, hPulse[i]);
        }
        float minW = 0.f;
        for (std::size_t i = 0; i < N; ++i) minW = std::min(minW, wPulse[i]);
        check(maxCtl < 1e-6f, "control hour eta stays at rest");
        check(maxPulse > 0.05f, "inflow pulse raises eta vs control");
        check(minW < -0.02f, "inflow pulse carries downstream momentum");
    }

    // 6. Braid — bed shoal is idempotent under repeated steps, and pushes
    //    water laterally away from the axis (#397).
    {
        const int w = 8, h = 8, N = w * h;
        std::vector<float> hB(N, 0.f), uB(N, 0.f), wB(N, 0.f), bB(N, 0.f);
        auto braid = [&]() {
            requireOk(applySWEEvent(reinterpret_cast<uintptr_t>(hB.data()), reinterpret_cast<uintptr_t>(uB.data()),
                                    reinterpret_cast<uintptr_t>(wB.data()), reinterpret_cast<uintptr_t>(bB.data()), w,
                                    h, 1.f, 0.f, 0.f, 1.2f, 2, 3.5f, 3.5f, 4.f, 1.5f, 0.05f),
                      "applySWEEvent");
        };
        braid();
        std::vector<float> bOnce = bB;
        for (int k = 0; k < 8; ++k) braid();
        float bedDrift = 0.f, maxBed = 0.f, leftPush = 0.f, rightPush = 0.f;
        for (std::size_t i = 0; i < N; ++i) {
            bedDrift = std::max(bedDrift, std::abs(bB[i] - bOnce[i]));
            maxBed = std::max(maxBed, bB[i]);
        }
        for (std::size_t j = 0; j < h; ++j) {
            for (std::size_t i = 0; i < w; ++i) {
                const float ddx = static_cast<float>(i) - 3.5f;
                const float val = uB[j * w + i];
                if (ddx > 0.f) rightPush = std::max(rightPush, val);
                if (ddx < 0.f) leftPush = std::min(leftPush, val);
            }
        }
        check(bedDrift < 1e-6f, "braid bed shoal is idempotent");
        check(maxBed > 0.5f, "braid raises the bed");
        check(rightPush > 0.f && leftPush < 0.f, "braid pushes water around the shoal");
    }

    // ------------------------------------------------------------------
    // 7. Window scroll (ABI 9). The SWE grid is a player-centred window that
    //    moves; scrollShallowWater moves h/u/w/b with the world so a splash
    //    stays put while the origin travels. Sign: shift = (oldOrigin -
    //    newOrigin) / dx, i.e. how far the content moves through the index
    //    frame, so a window travelling downstream (-Z) has a POSITIVE shiftZ.
    // ------------------------------------------------------------------
    {
        auto scroll = [](std::vector<float>& h, std::vector<float>& u, std::vector<float>& w, std::vector<float>* b,
                         int width, int height, int sx, int sz, float eta = 0.f, float uIn = 0.f, float wIn = 0.f) {
            requireOk(scrollShallowWater(reinterpret_cast<uintptr_t>(h.data()), reinterpret_cast<uintptr_t>(u.data()),
                                         reinterpret_cast<uintptr_t>(w.data()),
                                         b ? reinterpret_cast<uintptr_t>(b->data()) : 0, width, height, sx, sz, eta,
                                         uIn, wIn),
                      "scrollShallowWater");
        };

        // 7a. Kernel semantics on a small grid with a distinct value per cell.
        {
            constexpr int W = 16;
            constexpr int Hh = 12;
            const std::size_t sn = static_cast<std::size_t>(W * Hh);
            auto at = [](int x, int z) { return static_cast<std::size_t>(z * W + x); };

            std::vector<float> h(sn), u(sn), w(sn), b(sn);
            for (std::size_t i = 0; i < sn; ++i) {
                h[i] = 1.f + 0.01f * static_cast<float>(i);
                u[i] = -2.f - 0.01f * static_cast<float>(i);
                w[i] = 3.f + 0.01f * static_cast<float>(i);
                b[i] = 0.5f + 0.001f * static_cast<float>(i);
            }
            const std::vector<float> h0 = h, u0 = u, w0 = w, b0 = b;

            scroll(h, u, w, &b, W, Hh, 3, -2, 0.05f, 0.1f, -0.2f);
            bool moved = true, filled = true, bedExt = true;
            for (int z = 0; z < Hh; ++z) {
                for (int x = 0; x < W; ++x) {
                    const int sx = x - 3;
                    const int sz = z + 2;
                    const std::size_t i = at(x, z);
                    if (sx >= 0 && sx < W && sz >= 0 && sz < Hh) {
                        const std::size_t s = at(sx, sz);
                        moved = moved && h[i] == h0[s] && u[i] == u0[s] && w[i] == w0[s];
                    } else {
                        filled = filled && h[i] == 0.05f && u[i] == 0.1f && w[i] == -0.2f;
                    }
                    bedExt =
                        bedExt && b[i] == b0[at(std::min(std::max(sx, 0), W - 1), std::min(std::max(sz, 0), Hh - 1))];
                }
            }
            check(moved, "scroll: surviving cells take dst[x,z] = src[x-shiftX, z-shiftZ] exactly");
            check(filled, "scroll: entering cells take the inflow state");
            check(bedExt, "scroll: entering bed cells extend the nearest edge");

            // Sign. Positive shift moves content to higher indices; +Z is
            // upstream, so a window travelling downstream scrolls +shiftZ.
            std::fill(h.begin(), h.end(), 0.f);
            std::fill(u.begin(), u.end(), 0.f);
            std::fill(w.begin(), w.end(), 0.f);
            h[at(5, 6)] = 0.3f;
            scroll(h, u, w, nullptr, W, Hh, 0, 2);
            check(h[at(5, 8)] == 0.3f && h[at(5, 6)] == 0.f, "scroll: +shiftZ moves content to higher rows");
            scroll(h, u, w, nullptr, W, Hh, 3, 0);
            check(h[at(8, 8)] == 0.3f && h[at(5, 8)] == 0.f, "scroll: +shiftX moves content to higher columns");
            scroll(h, u, w, nullptr, W, Hh, -3, -2);
            check(h[at(5, 6)] == 0.3f, "scroll: opposite shift returns the content to its cell");

            // Leaving the window drops the water. Nothing wraps to the far edge.
            auto energy = [&]() {
                double sum = 0.0;
                for (float v : h) sum += std::abs(static_cast<double>(v));
                return sum;
            };
            std::fill(h.begin(), h.end(), 0.f);
            h[at(14, 6)] = 0.3f;
            scroll(h, u, w, nullptr, W, Hh, 3, 0);
            check(energy() == 0.0, "scroll: a bump leaving the high-column edge is gone, not wrapped");
            h[at(5, 10)] = 0.3f;
            scroll(h, u, w, nullptr, W, Hh, 0, 3);
            check(energy() == 0.0, "scroll: a bump leaving the upstream (high-row) edge is gone, not wrapped");
            h[at(1, 6)] = 0.3f;
            scroll(h, u, w, nullptr, W, Hh, -3, 0);
            check(energy() == 0.0, "scroll: a bump leaving the low-column edge is gone, not wrapped");

            // Saturation: a teleport-sized delta replaces the whole field and
            // never overflows the index arithmetic.
            for (int shift : {W, W + 5, std::numeric_limits<int>::max(), std::numeric_limits<int>::min()}) {
                std::fill(h.begin(), h.end(), 0.7f);
                b = b0;
                scroll(h, u, w, &b, W, Hh, shift, 0, 0.f);
                bool allRest = true;
                for (float v : h) allRest = allRest && v == 0.f;
                check(allRest, "scroll: |shift| >= extent replaces every cell");
                for (std::size_t i = 0; i < sn; ++i) {
                    if (!(std::abs(b[i] - b0[shift > 0 ? at(0, static_cast<int>(i) / W)
                                                       : at(W - 1, static_cast<int>(i) / W)]) == 0.f)) {
                        check(false, "scroll: saturated bed extends the edge it left through");
                        break;
                    }
                }
            }

            // Zero shift is a bitwise no-op; a null bed leaves the bed alone.
            h = h0;
            u = u0;
            w = w0;
            b = b0;
            scroll(h, u, w, &b, W, Hh, 0, 0, 9.f, 9.f, 9.f);
            check(h == h0 && u == u0 && w == w0 && b == b0, "scroll: zero shift changes nothing");
            scroll(h, u, w, nullptr, W, Hh, 2, 1);
            check(b == b0 && h != h0, "scroll: bPtr == 0 scrolls the field and leaves the bed alone");
        }

        // 7b. Lake at rest across a scroll + bed rewrite. h/u/w scroll, then the
        //     rasterizer rewrites b from the world function at the new origin,
        //     then the solver steps. The bed is world-fixed, so a flat free
        //     surface must generate no current however the window moves.
        {
            auto sloped = [](float wx, float wz) { return 0.4f + 0.3f * std::sin(0.3f * wx + 0.2f * wz); };
            std::vector<float> h(n, 0.f);
            std::vector<float> u(n, 0.f);
            std::vector<float> w(n, 0.f);
            std::vector<float> b(n, 0.f);
            float ox = 0.f, oz = 0.f;
            auto rewrite = [&]() {
                for (int z = 0; z < kHeight; ++z)
                    for (int x = 0; x < kWidth; ++x)
                        b[static_cast<std::size_t>(z * kWidth + x)] =
                            sloped(ox + static_cast<float>(x) * kDx, oz + static_cast<float>(z) * kDx);
            };
            rewrite();

            float maxVel = 0.f, maxDrift = 0.f;
            auto stepAndMeasure = [&](int steps) {
                for (int s = 0; s < steps; ++s) {
                    stepBed(h, u, w, b, 0.01f);
                    for (std::size_t i = 0; i < n; ++i) {
                        if (kH + h[i] - b[i] <= 1e-4f) continue;
                        maxVel = std::max(maxVel, std::max(std::abs(u[i]), std::abs(w[i])));
                        maxDrift = std::max(maxDrift, std::abs(h[i]));
                    }
                }
            };
            stepAndMeasure(5);
            // Includes the 3-cell scroll the contract calls out, on each axis and diagonally.
            const int moves[][2] = {{3, 0}, {0, -3}, {-2, 2}, {3, 3}};
            for (const auto& m : moves) {
                ox -= static_cast<float>(m[0]) * kDx;
                oz -= static_cast<float>(m[1]) * kDx;
                scroll(h, u, w, &b, kWidth, kHeight, m[0], m[1]);
                rewrite();
                stepAndMeasure(20);
            }
            check(maxVel < 1e-5f, "lake at rest across scroll + bed rewrite generates no current");
            check(maxDrift < 1e-5f, "lake at rest across scroll + bed rewrite keeps a flat surface");
        }

        // 7b'. A raised flat lake stays at rest only if the entering edge carries
        //      the same surface — that is what the explicit inflow argument is for.
        {
            constexpr float kEta = 0.05f;
            std::vector<float> h(n, kEta);
            std::vector<float> u(n, 0.f);
            std::vector<float> w(n, 0.f);
            std::vector<float> b(n, 0.f);
            scroll(h, u, w, &b, kWidth, kHeight, 3, -2, kEta);
            float maxVel = 0.f, maxDrift = 0.f;
            for (int s = 0; s < 30; ++s) {
                stepBed(h, u, w, b, 0.01f);
                for (std::size_t i = 0; i < n; ++i) {
                    maxVel = std::max(maxVel, std::max(std::abs(u[i]), std::abs(w[i])));
                    maxDrift = std::max(maxDrift, std::abs(h[i] - kEta));
                }
            }
            check(maxVel < 1e-5f && maxDrift < 1e-5f,
                  "scroll: inflowEta lets an entering edge continue a raised lake at rest");
        }

        // 7b''. Sampled U-channel: banks stay dry, thalweg stays wet, still at rest,
        //       as the window slides along and across the channel.
        {
            const float bankBed = kH + 2.f;
            const int halfChannel = 4;
            // Channel centre in world columns, fixed: 16 cells from the initial origin.
            const float centreX = 16.f * kDx;
            auto channel = [&](float wx) {
                const float offsetCells = std::abs(wx - centreX) / kDx;
                if (offsetCells > static_cast<float>(halfChannel) + 0.01f) return bankBed;
                const float r = offsetCells / static_cast<float>(halfChannel);
                return 0.9f * kH * r * r;
            };
            std::vector<float> h(n, 0.f);
            std::vector<float> u(n, 0.f);
            std::vector<float> w(n, 0.f);
            std::vector<float> b(n, 0.f);
            float ox = 0.f;
            auto rewrite = [&]() {
                for (int z = 0; z < kHeight; ++z)
                    for (int x = 0; x < kWidth; ++x)
                        b[static_cast<std::size_t>(z * kWidth + x)] = channel(ox + static_cast<float>(x) * kDx);
            };
            rewrite();
            // Settle: dry cells pin eta to the bed, as they do in the live field.
            for (int s = 0; s < 3; ++s) stepBed(h, u, w, b, 0.01f);

            float maxVel = 0.f, maxDrift = 0.f;
            bool bankDry = true, thalwegWet = true;
            const int moves[][2] = {{0, 3}, {2, 0}, {-3, -1}, {0, 5}};
            for (const auto& m : moves) {
                ox -= static_cast<float>(m[0]) * kDx;
                scroll(h, u, w, &b, kWidth, kHeight, m[0], m[1]);
                rewrite();
                for (int s = 0; s < 20; ++s) {
                    stepBed(h, u, w, b, 0.01f);
                    for (int z = 0; z < kHeight; ++z) {
                        for (int x = 0; x < kWidth; ++x) {
                            const std::size_t i = static_cast<std::size_t>(z * kWidth + x);
                            const float depth = kH + h[i] - b[i];
                            const bool inChannel = b[i] < bankBed;
                            if (inChannel) {
                                thalwegWet = thalwegWet && depth > 1e-3f;
                                maxVel = std::max(maxVel, std::max(std::abs(u[i]), std::abs(w[i])));
                                maxDrift = std::max(maxDrift, std::abs(h[i]));
                            } else {
                                bankDry = bankDry && depth <= 1e-4f;
                            }
                        }
                    }
                }
            }
            check(maxVel < 1e-5f && maxDrift < 1e-5f, "U-channel at rest across scrolls generates no current");
            check(bankDry, "U-channel banks stay dry across scrolls");
            check(thalwegWet, "U-channel thalweg stays wet across scrolls");
        }

        // 7c. A moving window tracks a fixed one. Same splash, same flat bed, same
        //     steps; one grid never moves, the other's window travels several
        //     cells. In world space the bump must stay where it is and evolve the
        //     same, so away from the edges the two agree to round-off.
        {
            std::vector<float> hR(n, 0.f), uR = hR, wR = hR;
            std::vector<float> hS = hR, uS = hR, wS = hR;
            const int cx = 16, cz = 12;  // splash cell in the FIXED grid's frame
            for (int dz = -3; dz <= 3; ++dz) {
                for (int dxc = -3; dxc <= 3; ++dxc) {
                    const float g2 = std::exp(-static_cast<float>(dxc * dxc + dz * dz) / 3.f);
                    hR[static_cast<std::size_t>((cz + dz) * kWidth + cx + dxc)] = 0.3f * g2;
                }
            }
            hS = hR;

            // Window travels +X one cell every 3 steps and -Z one cell every 6:
            // shiftX = -1 / shiftZ = +1 per the (old - new) / dx convention.
            int cellX = 0, cellZ = 0;
            for (int step = 0; step < 18; ++step) {
                if (step % 3 == 0 && step > 0) {
                    cellX += 1;
                    scroll(hS, uS, wS, nullptr, kWidth, kHeight, -1, 0);
                }
                if (step % 6 == 0 && step > 0) {
                    cellZ -= 1;
                    scroll(hS, uS, wS, nullptr, kWidth, kHeight, 0, 1);
                }
                stepFlat(hR, uR, wR, 0.01f);
                stepFlat(hS, uS, wS, 0.01f);
            }
            check(cellX == 5 && cellZ == -2, "fixture: window moved several cells on both axes");

            // World cell (i, j) of the scrolled grid is (i + cellX, j + cellZ) of the fixed one.
            float worst = 0.f, peak = 0.f;
            int peakX = -1, peakZ = -1;
            for (int j = 4; j < kHeight - 4; ++j) {
                for (int i = 4; i < kWidth - 4; ++i) {
                    const int fi = i + cellX;
                    const int fj = j + cellZ;
                    if (fi < 4 || fi >= kWidth - 4 || fj < 4 || fj >= kHeight - 4) continue;
                    const std::size_t s = static_cast<std::size_t>(j * kWidth + i);
                    const std::size_t r = static_cast<std::size_t>(fj * kWidth + fi);
                    worst =
                        std::max({worst, std::abs(hS[s] - hR[r]), std::abs(uS[s] - uR[r]), std::abs(wS[s] - wR[r])});
                    if (hS[s] > peak) {
                        peak = hS[s];
                        peakX = i + cellX;
                        peakZ = j + cellZ;
                    }
                }
            }
            check(peak > 0.02f, "fixture: the splash is still there after the scrolls");
            check(worst < 1e-6f, "scrolled window tracks the fixed window in world space");
            check(std::abs(peakX - cx) <= 1 && std::abs(peakZ - cz) <= 1,
                  "the splash stays on its world cell while the window moves");
        }
    }

    // ------------------------------------------------------------------
    // 8. Channel routing (routing.cpp, ABI 10) and the routed upstream edge
    //    (stepShallowWaterInflow). A 20-segment chain of ~100 m reaches.
    // ------------------------------------------------------------------
    {
        constexpr int kSeg = 20;
        constexpr float kQ0 = 40.f;       // base discharge (m³/s)
        constexpr float kRelease = 14.f;  // dam release on top (0.35 × base)
        constexpr float kRouteDt = 1.f;
        std::vector<float> L(kSeg), S(kSeg), B(kSeg);
        for (std::size_t k = 0; k < kSeg; ++k) {
            L[k] = 95.f + 2.f * static_cast<float>(k % 5);
            S[k] = 0.03f + 0.005f * static_cast<float>(k % 3);
            B[k] = 10.f + static_cast<float>(k % 4);
        }
        std::vector<float> storage(kSeg * ROUTING_SUBREACHES), outflow(kSeg), lag(kSeg);
        auto P = [](std::vector<float>& v) { return reinterpret_cast<uintptr_t>(v.data()); };
        auto totalStorage = [&]() {
            double s = 0.0;
            for (float v : storage) s += static_cast<double>(v);
            return s;
        };

        // 8a. Steady state carries its discharge through unchanged.
        requireOk(routeReachSteady(P(L), P(S), P(B), kSeg, kQ0, P(storage), P(outflow)), "routeReachSteady");
        for (int t = 0; t < 200; ++t)
            requireOk(routeReach(P(L), P(S), P(B), kSeg, kQ0, kRouteDt, P(storage), P(outflow)), "routeReach");
        checkClose(outflow[kSeg - 1], kQ0, 1e-4f, "routing: steady discharge stays steady");

        // 8b. Step release at the head: the far segment only answers after the
        //     routed lag, and then it does answer.
        requireOk(routeReachTravelTime(P(L), P(S), P(B), kSeg, kQ0, P(lag)), "routeReachTravelTime");
        const float lagFar = lag[kSeg - 1];
        check(lagFar > 60.f && lagFar < 1200.f, "routing: 2 km travel time is minutes, not hours or zero");
        for (std::size_t k = 1; k < kSeg; ++k) check(lag[k] > lag[k - 1], "routing: lag grows downstream");
        requireOk(routeReachSteady(P(L), P(S), P(B), kSeg, kQ0, P(storage), P(outflow)), "routeReachSteady");
        float riseAtHalfLag = -1.f, riseAtLag = -1.f, riseLate = -1.f;
        const int steps = static_cast<int>(3.f * lagFar / kRouteDt);
        for (int t = 1; t <= steps; ++t) {
            requireOk(routeReach(P(L), P(S), P(B), kSeg, kQ0 + kRelease, kRouteDt, P(storage), P(outflow)),
                      "routeReach");
            const float time = static_cast<float>(t) * kRouteDt;
            const float rise = (outflow[kSeg - 1] - kQ0) / kRelease;
            if (riseAtHalfLag < 0.f && time >= 0.5f * lagFar) riseAtHalfLag = rise;
            if (riseAtLag < 0.f && time >= 1.25f * lagFar) riseAtLag = rise;
            riseLate = rise;
        }
        check(riseAtHalfLag >= -1e-5f && riseAtHalfLag < 0.02f, "routing: nothing arrives before the lag");
        check(riseAtLag > 0.5f, "routing: the release has arrived by 1.25 × lag");
        checkClose(riseLate, 1.f, 1e-3f, "routing: the full release arrives");

        // 8c. Volume: a finite pulse in, everything out, nothing gained.
        requireOk(routeReachSteady(P(L), P(S), P(B), kSeg, kQ0, P(storage), P(outflow)), "routeReachSteady");
        const double s0 = totalStorage();
        double in = 0.0, out = 0.0;
        for (int t = 0; t < 4000; ++t) {
            const float q = (t < 300) ? kQ0 + kRelease : kQ0;
            requireOk(routeReach(P(L), P(S), P(B), kSeg, q, kRouteDt, P(storage), P(outflow)), "routeReach");
            in += static_cast<double>(q) * static_cast<double>(kRouteDt);
            out += static_cast<double>(outflow[kSeg - 1]) * static_cast<double>(kRouteDt);
        }
        const double balance = in - out - (totalStorage() - s0);
        check(std::abs(balance) < 1e-4 * in, "routing: volume in = out + stored (1e-4 of throughput)");
        check(out <= in + 1e-4 * in, "routing: never gains volume");

        // 8d. Rating: the reference discharge is exactly still water.
        const RoutedEdge rest = routedEdgeState(kQ0, kQ0, kH, kG);
        check(rest.eta == 0.f && rest.speed == 0.f, "routedEdgeState: Qref is exactly rest");
        const RoutedEdge high = routedEdgeState(kQ0 + kRelease, kQ0, kH, kG);
        checkClose(high.eta, kH * (std::pow((kQ0 + kRelease) / kQ0, 0.6f) - 1.f), 1e-5f,
                   "routedEdgeState: Manning rating");
        check(high.speed > 0.f, "routedEdgeState: a raised stage moves downstream");

        auto P2 = [](std::vector<float>& v) { return reinterpret_cast<uintptr_t>(v.data()); };
        auto stepEdge = [&](std::vector<float>& h, std::vector<float>& u, std::vector<float>& w, std::vector<float>* b,
                            float dt, float edgeEta) {
            (void)stepShallowWaterInflow(P2(h), P2(u), P2(w), b ? P2(*b) : 0, kWidth, kHeight, dt, kG, kDx, kH,
                                         edgeEta);
        };

        // 8e. Lake at rest with the edge on: the reference discharge over a
        //     bumpy, partly dry bed invents no slope — η steps bit-for-bit like
        //     the transmissive solver, still inside the 3b tolerance.
        {
            std::vector<float> h(n, 0.f), u(n, 0.f), w(n, 0.f), b(n, 0.f);
            for (std::size_t z = 0; z < kHeight; ++z) {
                for (std::size_t x = 0; x < kWidth; ++x) {
                    const float r = std::hypot(static_cast<float>(x) - 16.f, static_cast<float>(z) - 22.f);
                    b[z * kWidth + x] = std::max(0.f, 1.4f - 0.15f * r);  // bump through the top edge
                    if (x < 3) b[z * kWidth + x] = 1.6f;                  // dry bank column
                }
            }
            for (std::size_t i = 0; i < n; ++i)
                if (b[i] > kH) h[i] = b[i] - kH;  // dry: surface pinned to bed
            std::vector<float> hT = h, uT = u, wT = w;
            for (int t = 0; t < 400; ++t) {
                stepEdge(h, u, w, &b, 1.f / 60.f, rest.eta);
                stepBed(hT, uT, wT, b, 1.f / 60.f);
            }
            // η is the slope the player sees: identical to the transmissive
            // step. Velocities may differ by round-off once the solver's own
            // float residue (~1e-7 m/s) reaches the edge characteristics.
            bool sameEta = true;
            float maxVel = 0.f, dVel = 0.f;
            for (std::size_t i = 0; i < n; ++i) {
                sameEta = sameEta && h[i] == hT[i];
                maxVel = std::max({maxVel, std::abs(u[i]), std::abs(w[i])});
                dVel = std::max({dVel, std::abs(u[i] - uT[i]), std::abs(w[i] - wT[i])});
            }
            check(sameEta, "edge inflow at Qref: eta bit-identical to the transmissive step");
            check(dVel < 1e-6f, "edge inflow at Qref: velocity matches transmissive to round-off");
            check(maxVel < 2e-3f, "edge inflow at Qref: lake at rest (3b tolerance)");
        }

        // 8f. A raised edge stage enters from the upstream (high-row) edge and
        //     flows downstream (−Z); the downstream edge does not reflect it.
        {
            std::vector<float> h(n, 0.f), u(n, 0.f), w(n, 0.f);
            const float eta = high.eta;
            for (int t = 0; t < 30; ++t) stepEdge(h, u, w, nullptr, 1.f / 60.f, eta);
            const int mid = kWidth / 2;
            check(h[(kHeight - 1) * kWidth + mid] > 0.5f * eta, "edge stage: top row rises toward the routed stage");
            check(w[(kHeight - 1) * kWidth + mid] < 0.f, "edge stage: the inflow moves downstream (−Z)");
            check(std::abs(h[0 * kWidth + mid]) < 1e-4f, "edge stage: the far edge has not heard of it yet");
            check(std::abs(u[(kHeight - 1) * kWidth + mid]) < 1e-5f,
                  "edge stage: no lateral current from a uniform edge");
            for (int t = 0; t < 1200; ++t) stepEdge(h, u, w, nullptr, 1.f / 60.f, eta);
            float lo = 1e9f, hi = -1e9f;
            for (std::size_t i = 0; i < n; ++i) {
                lo = std::min(lo, h[i]);
                hi = std::max(hi, h[i]);
            }
            check(lo > 0.5f * eta && hi < 1.5f * eta, "edge stage: the window fills to the routed stage, no runaway");
        }

        // 8g. The whole chain: a release at the head reaches a downstream
        //     segment's edge stage only after that segment's lag.
        {
            const int k = kSeg - 1;
            requireOk(routeReachSteady(P(L), P(S), P(B), kSeg, kQ0, P(storage), P(outflow)), "routeReachSteady");
            float early = -1.f, late = -1.f;
            for (int t = 1; t <= steps; ++t) {
                requireOk(routeReach(P(L), P(S), P(B), kSeg, kQ0 + kRelease, kRouteDt, P(storage), P(outflow)),
                          "routeReach");
                const float time = static_cast<float>(t) * kRouteDt;
                const float eta = routedEdgeState(outflow[k], kQ0, kH, kG).eta;
                if (early < 0.f && time >= 0.5f * lag[k]) early = eta;
                if (late < 0.f && time >= 1.5f * lag[k]) late = eta;
            }
            check(early < 0.01f, "routed edge: stage flat before the lag");
            check(late > 0.5f * high.eta, "routed edge: stage raised after the lag");
            // Goldens, mirrored in smoke_test.mjs against the WASM build (same
            // chain, same numbers, same 1e-4 relative tolerance). Bitwise
            // host == wasm is native_digest.h's job; these are physics.
            checkClose(lagFar, 264.890015f, 1e-4f, "routing golden: far-segment lag (s)");
            checkClose(riseAtLag, 0.999229f, 1e-4f, "routing golden: release fraction at 1.25 x lag");
            checkClose(high.eta, 0.197293f, 1e-4f, "routing golden: edge stage for +35% discharge");
        }

        // 8h. Lateral inflow (ABI 14): rain over reach 2 feeds reach 2 at once,
        //     the reaches below with the routed lag, never the reaches above;
        //     zero lateral is routeReach bit for bit; volume still balances.
        {
            constexpr int kStorm = 2;
            std::vector<float> lateral(kSeg, 0.f);
            std::vector<float> storageA(kSeg * ROUTING_SUBREACHES), outflowA(kSeg);
            requireOk(routeReachSteady(P(L), P(S), P(B), kSeg, kQ0, P(storage), P(outflow)), "routeReachSteady");
            requireOk(routeReachSteady(P(L), P(S), P(B), kSeg, kQ0, P(storageA), P(outflowA)), "routeReachSteady");
            bool same = true;
            for (int t = 0; t < 50; ++t) {
                requireOk(routeReach(P(L), P(S), P(B), kSeg, kQ0 + kRelease, kRouteDt, P(storage), P(outflow)),
                          "routeReach");
                requireOk(routeReachLateral(P(L), P(S), P(B), kSeg, kQ0 + kRelease, P(lateral), kRouteDt, P(storageA),
                                            P(outflowA)),
                          "routeReachLateral");
                for (std::size_t k = 0; k < kSeg; ++k) same = same && outflow[k] == outflowA[k];
            }
            check(same, "lateral: all-zero lateral routes bit for bit like routeReach");

            requireOk(routeReachSteady(P(L), P(S), P(B), kSeg, kQ0, P(storage), P(outflow)), "routeReachSteady");
            lateral[kStorm] = kRelease;
            const double stormS0 = totalStorage();
            double stormIn = 0.0, stormOut = 0.0;
            float firstAt2 = -1.f, firstAt0 = -1.f, firstAtLast = -1.f;
            for (int t = 1; t <= 4000; ++t) {
                const bool raining = t <= 300;
                lateral[kStorm] = raining ? kRelease : 0.f;
                requireOk(routeReachLateral(P(L), P(S), P(B), kSeg, kQ0, P(lateral), kRouteDt, P(storage), P(outflow)),
                          "routeReachLateral");
                stormIn += static_cast<double>(kQ0 + (raining ? kRelease : 0.f)) * static_cast<double>(kRouteDt);
                stormOut += static_cast<double>(outflow[kSeg - 1]) * static_cast<double>(kRouteDt);
                const float time = static_cast<float>(t) * kRouteDt;
                // Stage into a reach = what joins it: the outflow above (head
                // for reach 0) plus its own lateral.
                const float into2 = outflow[kStorm - 1] + lateral[kStorm];
                if (firstAt2 < 0.f && into2 > kQ0 + 0.5f * kRelease) firstAt2 = time;
                if (firstAt0 < 0.f && outflow[0] > kQ0 + 0.01f * kRelease) firstAt0 = time;
                if (firstAtLast < 0.f && outflow[kSeg - 1] > kQ0 + 0.5f * kRelease) firstAtLast = time;
            }
            check(firstAt2 > 0.f && firstAt2 <= kRouteDt, "lateral: rain over reach 2 raises reach 2 at once");
            check(firstAt0 < 0.f, "lateral: the reaches above the storm never see it");
            check(firstAtLast > firstAt2 + 0.5f * (lag[kSeg - 1] - lag[kStorm]),
                  "lateral: the reaches below hear it after the lag");
            const double stormBalance = stormIn - stormOut - (totalStorage() - stormS0);
            check(std::abs(stormBalance) < 1e-4 * stormIn, "lateral: volume in (head + lateral) = out + stored");
        }
    }

    // 8j. The tide (ABI 19): the mouth stage is a bounded cosine, exactly 0
    //     without a tide; the tidal step at a zero stage over still water is
    //     the inflow step bit for bit; a high tide backs the river up and slows
    //     it, a low tide speeds it.
    {
        // Stage: zero tides, the cycle's shape, the bounds, non-finite input.
        bool zero = true, bounded = true, symmetric = true;
        for (int k = -96; k <= 96; ++k) {
            const float hour = 0.25f * static_cast<float>(k);
            zero = zero && routingDownstreamStage(hour, 0.f, 12.5f, 3.f) == 0.f &&
                   routingDownstreamStage(hour, -1.f, 12.5f, 3.f) == 0.f &&
                   routingDownstreamStage(hour, 1.f, 0.5f, 3.f) == 0.f;
            const float eta = routingDownstreamStage(hour, 0.8f, 12.5f, 3.f);
            bounded = bounded && std::abs(eta) <= 0.8f;
            // cos is even about high water.
            const float mirror = routingDownstreamStage(6.f - hour, 0.8f, 12.5f, 3.f);
            symmetric = symmetric && std::abs(eta - mirror) < 1e-5f;
        }
        check(zero, "tide: amplitude <= 0 or a period under the minimum is exactly 0");
        check(bounded, "tide: |stage| <= amplitude");
        check(symmetric, "tide: the cycle is even about high water");
        checkClose(routingDownstreamStage(3.f, 0.8f, 12.5f, 3.f), 0.8f, 1e-6f, "tide: high water at the phase hour");
        checkClose(routingDownstreamStage(9.25f, 0.8f, 12.5f, 3.f), -0.8f, 1e-6f, "tide: low water half a period on");
        checkClose(routingDownstreamStage(3.f + 12.5f * 3.f, 0.8f, 12.5f, 3.f), 0.8f, 1e-5f,
                   "tide: periodic over days");
        check(std::abs(routingDownstreamStage(6.125f, 0.8f, 12.5f, 3.f)) < 1e-6f, "tide: mean level a quarter on");
        checkClose(routingDownstreamStage(3.f, 99.f, 12.5f, 3.f), ROUTING_TIDE_MAX_AMPLITUDE, 1e-6f,
                   "tide: amplitude clamped to ROUTING_TIDE_MAX_AMPLITUDE");
        const float kNaNf = std::numeric_limits<float>::quiet_NaN();
        const float kInff = std::numeric_limits<float>::infinity();
        check(routingDownstreamStage(kNaNf, 1.f, 12.5f, 3.f) == 0.f &&
                  routingDownstreamStage(1.f, kInff, 12.5f, 3.f) == 0.f &&
                  routingDownstreamStage(1.f, 1.f, kNaNf, 3.f) == 0.f &&
                  routingDownstreamStage(3e38f, 1.f, 12.5f, -3e38f) == 0.f,
              "tide: non-finite input is no tide");

        auto P3 = [](std::vector<float>& v) { return reinterpret_cast<uintptr_t>(v.data()); };
        // Lake at rest, stage 0 at both edges: the tidal step is the inflow step, bit for bit.
        {
            std::vector<float> h(n, 0.f), u(n, 0.f), w(n, 0.f), b(n, 0.f);
            for (std::size_t z = 0; z < kHeight; ++z)
                for (std::size_t x = 0; x < kWidth; ++x)
                    b[z * kWidth + x] = x < 3 ? 1.6f : 0.25f * static_cast<float>((x + 2 * z) % 3);
            for (std::size_t i = 0; i < n; ++i)
                if (b[i] > kH) h[i] = b[i] - kH;
            std::vector<float> hI = h, uI = u, wI = w;
            for (int t = 0; t < 300; ++t) {
                (void)stepShallowWaterTidal(P3(h), P3(u), P3(w), P3(b), kWidth, kHeight, 1.f / 60.f, kG, kDx, kH, 0.f,
                                            0.f);
                (void)stepShallowWaterInflow(P3(hI), P3(uI), P3(wI), P3(b), kWidth, kHeight, 1.f / 60.f, kG, kDx, kH,
                                             0.f);
            }
            bool same = true;
            for (std::size_t i = 0; i < n; ++i) same = same && h[i] == hI[i] && u[i] == uI[i] && w[i] == wI[i];
            check(same, "tide: stage 0 over still water is the inflow step bit for bit");
        }
        // A river runs through the window (routed stage at the top); the sea at the bottom.
        const auto run = [&](float downEta, std::vector<float>& h, std::vector<float>& w) {
            std::vector<float> u(n, 0.f);
            h.assign(n, 0.f);
            w.assign(n, 0.f);
            for (int t = 0; t < 900; ++t)
                (void)stepShallowWaterTidal(P3(h), P3(u), P3(w), 0, kWidth, kHeight, 1.f / 60.f, kG, kDx, kH, 0.2f,
                                            downEta);
        };
        std::vector<float> hHigh, wHigh, hLow, wLow, hMid, wMid;
        run(0.3f, hHigh, wHigh);
        run(-0.3f, hLow, wLow);
        run(0.f, hMid, wMid);
        const int mid = kWidth / 2;
        const auto meanRow = [&](const std::vector<float>& v, std::size_t z) {
            float s = 0.f;
            for (std::size_t x = 0; x < kWidth; ++x) s += v[z * kWidth + x];
            return s / static_cast<float>(kWidth);
        };
        check(meanRow(hHigh, 0) > meanRow(hMid, 0) + 0.1f, "tide: high water raises the estuary row");
        check(meanRow(hLow, 0) < meanRow(hMid, 0) - 0.1f, "tide: low water lowers it");
        // Downstream is −Z: a slower river is a w closer to (or above) zero.
        const float wH = meanRow(wHigh, kHeight / 4), wM = meanRow(wMid, kHeight / 4), wL = meanRow(wLow, kHeight / 4);
        check(wH > wM && wM > wL, "tide: high water slows the river, low water speeds it");
        check(wL < 0.f, "tide: at low water the river runs downstream (−Z)");
        bool finite = true;
        for (std::size_t i = 0; i < n; ++i)
            finite = finite && std::isfinite(hHigh[i]) && std::isfinite(wHigh[i]) && std::isfinite(hLow[i]);
        check(finite, "tide: the field stays finite");
        check(std::abs(hHigh[mid]) < 1.f, "tide: no runaway at the held edge");
        // A stage past the clamp is held at 2 H, never more.
        {
            std::vector<float> h(n, 0.f), u(n, 0.f), w(n, 0.f);
            for (int t = 0; t < 600; ++t)
                (void)stepShallowWaterTidal(P3(h), P3(u), P3(w), 0, kWidth, kHeight, 1.f / 60.f, kG, kDx, kH, 0.f,
                                            50.f);
            float hi = -1e9f;
            for (float v : h) hi = std::max(hi, v);
            check(std::isfinite(hi) && hi <= 2.f * kH + 0.5f, "tide: the stage clamp holds a surge to 2 H");
        }
    }

    // 8i. Surge front (applySWEEvent kind 4, ABI 14): a band across the whole
    //     window takes the stage step and the bore's downstream speed; it only
    //     raises, and cells off the band are untouched.
    {
        const int w = 8, h = 16, N = w * h;
        std::vector<float> hS(N, 0.f), uS(N, 0.f), wS(N, 0.f), bS(N, 0.f);
        auto surge = [&](float cz) {
            requireOk(applySWEEvent(reinterpret_cast<uintptr_t>(hS.data()), reinterpret_cast<uintptr_t>(uS.data()),
                                    reinterpret_cast<uintptr_t>(wS.data()), reinterpret_cast<uintptr_t>(bS.data()), w,
                                    h, 1.f, 0.f, 0.f, 1.2f, 4, 3.5f, cz, 2.f, 0.3f, 1.f / 60.f),
                      "applySWEEvent");
        };
        for (int t = 0; t < 60; ++t) surge(10.f);
        float edgeLo = 1e9f, centre = 0.f, offBand = 0.f, minW = 0.f;
        for (std::size_t i = 0; i < w; ++i) {
            edgeLo = std::min(edgeLo, hS[10 * w + i]);
            centre = std::max(centre, hS[10 * w + i]);
            offBand = std::max({offBand, std::abs(hS[2 * w + i]), std::abs(wS[2 * w + i])});
            minW = std::min(minW, wS[10 * w + i]);
        }
        check(edgeLo > 0.25f, "surge: the band spans the window (cx is not a centre)");
        check(centre <= 0.3f + 1e-6f, "surge: the stage settles on the step, not past it");
        check(minW < -0.1f, "surge: the water under the front moves downstream");
        check(offBand == 0.f, "surge: cells off the band are untouched");
        hS[10 * w + 3] = 0.6f;
        surge(10.f);
        check(hS[10 * w + 3] == 0.6f, "surge: water above the step is left alone");
    }

    // ------------------------------------------------------------------
    // Non-finite scalars: a NaN slips past `x <= 0` and `std::max(x, lo)`
    // (which returns its first operand), so before these guards one NaN dt
    // turned the whole SWE field into NaN and one NaN head discharge poisoned
    // the routed chain, both for the rest of the session.
    // ------------------------------------------------------------------
    {
        constexpr float kNaN = std::numeric_limits<float>::quiet_NaN();
        constexpr float kInf = std::numeric_limits<float>::infinity();
        const auto P = [](auto& v) { return reinterpret_cast<uintptr_t>(v.data()); };
        const auto finite = [](const std::vector<float>& v) {
            return std::all_of(v.begin(), v.end(), [](float x) { return std::isfinite(x); });
        };

        constexpr int kW = 12;
        constexpr int kZ = 10;
        const std::size_t cells = static_cast<std::size_t>(kW) * kZ;
        std::vector<float> h(cells), u(cells, 0.5f), w(cells, -0.25f), b(cells, 0.1f);
        for (std::size_t i = 0; i < cells; ++i) h[i] = 0.05f * std::sin(0.7f * static_cast<float>(i));
        const std::vector<float> h0 = h;
        (void)stepShallowWater(P(h), P(u), P(w), P(b), kW, kZ, kNaN, kG, kDx, kH);
        (void)stepShallowWaterInflow(P(h), P(u), P(w), P(b), kW, kZ, kNaN, kG, kDx, kH, 0.1f);
        (void)stepShallowWater(P(h), P(u), P(w), P(b), kW, kZ, 0.01f, kNaN, kDx, kH);
        (void)stepShallowWater(P(h), P(u), P(w), P(b), kW, kZ, 0.01f, kG, kNaN, kH);
        (void)stepShallowWater(P(h), P(u), P(w), P(b), kW, kZ, 0.01f, kG, kDx, kNaN);
        (void)stepShallowWater(P(h), P(u), P(w), P(b), kW, kZ, 0.01f, kInf, kDx, kH);
        (void)stepShallowWater(P(h), P(u), P(w), P(b), kW, kZ, 0.01f, kG, kInf, kH);
        (void)stepShallowWater(P(h), P(u), P(w), P(b), kW, kZ, 0.01f, kG, kDx, kInf);
        check(h == h0, "swe: a NaN / inf dt, g, dx or H steps nothing");
        // ABI 17: a sub-cycled step cannot integrate +inf, so it is rejected.
        check(stepShallowWater(P(h), P(u), P(w), P(b), kW, kZ, kInf, kG, kDx, kH) == 0.f && h == h0,
              "swe: dt = +inf is rejected (returns 0, steps nothing)");
        check(stepShallowWater(P(h), P(u), P(w), P(b), kW, kZ, 0.01f, kG, kDx, kH) == 0.01f && h != h0,
              "swe: a finite dt within the CFL limit returns itself");
        requireRejected(
            applySWEEvent(P(h), P(u), P(w), P(b), kW, kZ, kDx, 0.f, 0.f, kH, 0, 4.f, 4.f, 2.f, kInf, 0.016f),
            "applySWEEvent");
        requireRejected(applySWEEvent(P(h), P(u), P(w), P(b), kW, kZ, kDx, 0.f, 0.f, kH, 0, 4.f, 4.f, 2.f, 1.f, kInf),
                        "applySWEEvent");
        requireOk(applySWEEvent(P(h), P(u), P(w), P(b), kW, kZ, kDx, 0.f, 0.f, kInf, 0, 4.f, 4.f, 2.f, 1.f, 0.016f),
                  "applySWEEvent");
        requireOk(scrollShallowWater(P(h), P(u), P(w), P(b), kW, kZ, 2, -3, kNaN, kInf, -kInf), "scrollShallowWater");
        check(finite(h) && finite(u) && finite(w) && finite(b),
              "swe: NaN / inf event and inflow scalars stay out of the field");
        check(applySWEEvent(P(h), P(u), P(w), P(b), kW, kZ, kDx, 0.f, 0.f, kH, 0, 4.f, 4.f, 2.f, kInf, 0.016f) ==
                      WS_REJECTED &&
                  applySWEEvent(P(h), P(u), P(w), P(b), kW, kZ, kDx, 0.f, 0.f, kH, 0, 4.f, 4.f, 2.f, 1.f, 0.016f) ==
                      WS_OK &&
                  scrollShallowWater(P(h), P(u), P(w), P(b), SWE_MAX_GRID_EXTENT + 1, kZ, 1, 0, 0.f, 0.f, 0.f) ==
                      WS_REJECTED &&
                  scrollShallowWater(P(h), P(u), P(w), P(b), kW, kZ, 0, 0, 0.f, 0.f, 0.f) == WS_OK,
              "swe: applySWEEvent / scrollShallowWater report WS_REJECTED / WS_OK");

        // A NaN (or inf) in one velocity cell (#533): the lift reads it as 0,
        // so the non-finite count goes to zero instead of growing two cells
        // per step through d·NaN and the HLL branch.
        {
            std::vector<float> hn(cells, 0.f), un(cells, 0.3f), wn(cells, -0.2f), bn(cells, 0.f);
            un[5 * kW + 6] = kNaN;
            wn[3 * kW + 2] = kInf;
            hn[7 * kW + 9] = kNaN;
            const auto bad = [&]() {
                std::size_t c = 0;
                for (std::size_t i = 0; i < cells; ++i) {
                    c += !std::isfinite(hn[i]) || !std::isfinite(un[i]) || !std::isfinite(wn[i]);
                }
                return c;
            };
            std::size_t before = bad();
            bool neverGrew = true;
            for (int k = 0; k < 20; ++k) {
                (void)stepShallowWater(P(hn), P(un), P(wn), P(bn), kW, kZ, 0.02f, kG, kDx, kH);
                const std::size_t now = bad();
                neverGrew = neverGrew && now <= before;
                before = now;
            }
            check(neverGrew && before == 0, "swe: a NaN / inf u, w or eta cell heals instead of spreading");
        }

        constexpr int kSegs = 3;
        std::vector<float> L(kSegs, 100.f), S(kSegs, 0.01f), B(kSegs, 12.f), lateral(kSegs, 0.f);
        std::vector<float> storage(static_cast<std::size_t>(kSegs) * ROUTING_SUBREACHES), outflow(kSegs), lag(kSegs);
        requireOk(routeReachSteady(P(L), P(S), P(B), kSegs, 5.f, P(storage), P(outflow)), "routeReachSteady");
        requireOk(routeReach(P(L), P(S), P(B), kSegs, kNaN, 1.f, P(storage), P(outflow)), "routeReach");
        requireOk(routeReach(P(L), P(S), P(B), kSegs, kInf, 1.f, P(storage), P(outflow)), "routeReach");
        requireRejected(routeReach(P(L), P(S), P(B), kSegs, 5.f, kInf, P(storage), P(outflow)), "routeReach");
        requireRejected(routeReach(P(L), P(S), P(B), kSegs, 5.f, 1e-40f, P(storage), P(outflow)), "routeReach");
        L[1] = kNaN;
        B[2] = kNaN;
        requireOk(routeReachLateral(P(L), P(S), P(B), kSegs, 5.f, P(lateral), 1.f, P(storage), P(outflow)),
                  "routeReachLateral");
        requireOk(routeReachTravelTime(P(L), P(S), P(B), kSegs, kNaN, P(lag)), "routeReachTravelTime");
        requireOk(routeReachSteady(P(L), P(S), P(B), kSegs, kNaN, P(storage), P(outflow)), "routeReachSteady");
        requireOk(routeReach(P(L), P(S), P(B), kSegs, 5.f, 1.f, P(storage), P(outflow)), "routeReach");
        check(finite(storage) && finite(outflow) && finite(lag),
              "routing: NaN / inf head discharge, dt, length or width stays finite");
        const RoutedEdge inf = routedEdgeState(6.f, 5.f, kInf, kG);
        check(inf.eta == 0.f && inf.speed == 0.f, "routedEdgeState: an infinite H is rest");

        const uintptr_t soa = allocateParticleSoA(8);
        const std::span<const float> planes(reinterpret_cast<const float*>(soa), 8 * PARTICLE_SOA_PLANES);
        uint32_t seed = 7u;
        check(initWaterfallParticles(soa, 8, 8, kNaN, 10.f, 1.f, 0.5f, seed, seedAt(seed)) == WS_REJECTED && seed == 7u,
              "particles: a NaN chute is rejected and leaves the seed alone (#575: a status, not the input seed)");
        requireOk(initWaterfallParticles(soa, 8, 8, 4.f, 10.f, 1.f, 0.5f, seed, seedAt(seed)),
                  "initWaterfallParticles");
        check(seed != 7u, "particles: an accepted init writes the advanced seed through seedOut");
        const uint32_t before = seed;
        check(stepWaterfallParticles(soa, 8, 8, kNaN, 4.f, 10.f, 1.f, seed, seedAt(seed)) == WS_REJECTED &&
                  stepWaterfallParticles(soa, 8, 8, 0.016f, kInf, 10.f, 1.f, seed, seedAt(seed)) == WS_REJECTED &&
                  seed == before,
              "particles: rejected steps return WS_REJECTED and write no seed");
        check(stepWaterfallParticles(soa, 8, 8, 0.016f, 4.f, 10.f, 1.f, seed, 0) == WS_REJECTED,
              "particles: a null seedOut is rejected");
        requireRejected(stepSplashParticles(soa, 8, 8, kNaN, -9.8f, 0.98f), "stepSplashParticles");
        requireRejected(stepSplashParticles(soa, 8, 8, 0.016f, kNaN, 0.98f), "stepSplashParticles");
        check(std::all_of(planes.begin(), planes.end(), [](float x) { return std::isfinite(x); }),
              "particles: NaN / inf scalars never reach the SoA");
        freeParticleSoA(soa);
    }

    // ------------------------------------------------------------------
    // Dry-front mass drift (#575 D), measured and pinned.
    // ------------------------------------------------------------------
    {
        constexpr int kFrontW = 80;
        constexpr int kFrontZ = 24;
        constexpr float kFrontDx = 0.5f;
        constexpr float kFrontH = 1.f;
        const auto flat = [](int) { return 0.5f; };
        // Dam break: 0.8 m of water over the left quarter of a flat bed at 0.5 m, the rest dry.
        const auto dam = [](int x) { return x < 20 ? 0.3f : -10.f; };
        // Beach: the bed rises 0.2 -> 1.4 m left to right (dry past the still line), and the
        // surface starts tilted ±0.15 m, so the shoreline runs up and down the beach.
        const auto beachBed = [](int x) { return 0.2f + 1.2f * static_cast<float>(x) / static_cast<float>(kFrontW); };
        const auto tilt = [](int x) { return 0.15f * std::cos(3.14159265f * static_cast<float>(x) / 56.f); };
        // dt 1/60 s is the game's regime (the CFL limit, ~0.07 s here, never binds); 0.2 s
        // sub-cycles at the Courant limit every step, where a dry front's |v| + 2c makes
        // the scan's C = 0.4 an effective 0.8.
        struct Case {
            const char* name;
            DryFrontDrift r;
        };
        const Case cases[] = {
            {"dam break, dt 1/60", dryFrontRun(kFrontW, kFrontZ, kFrontDx, kFrontH, 1.f / 60.f, flat, dam)},
            {"beach, dt 1/60", dryFrontRun(kFrontW, kFrontZ, kFrontDx, kFrontH, 1.f / 60.f, beachBed, tilt)},
            {"dam break, CFL-bound", dryFrontRun(kFrontW, kFrontZ, kFrontDx, kFrontH, 0.2f, flat, dam)},
            {"beach, CFL-bound", dryFrontRun(kFrontW, kFrontZ, kFrontDx, kFrontH, 0.2f, beachBed, tilt)},
        };
        for (const Case& c : cases) {
            std::printf("dry-front %-21s 10000 steps: drift %+.3e (worst %.3e), dry pin %.3e, largest clamp %.3e m\n",
                        c.name, c.r.drift, c.r.worstDrift, c.r.dryCut, static_cast<double>(c.r.largestClamp));
            // The clamp creates nothing: the HLL update never drives a depth below zero.
            check(c.r.largestClamp == 0.f, "dry-front: the max(0, d) clamp never fires (WASM.md, #575 D)");
            // What is lost is the film the dry pin zeroes, and nothing else (rounding aside).
            check(std::abs(c.r.drift + c.r.dryCut) < 1e-4, "dry-front: the volume drift is the dry pin's film");
            check(c.r.worstDrift < 2e-3, "dry-front: under 0.2 % of the volume over 10000 steps (WASM.md)");
        }
    }

    // ------------------------------------------------------------------
    // Finite or refused (ABI 18, #575): no export returns WS_OK with a
    // non-finite output. Each case below used to.
    // ------------------------------------------------------------------
    {
        const auto P = [](auto& v) { return reinterpret_cast<uintptr_t>(v.data()); };
        constexpr float kNaN = std::numeric_limits<float>::quiet_NaN();
        constexpr float kInf = std::numeric_limits<float>::infinity();
        // Forces: rows 1-3 are poisoned (NaN posY, +inf velX, a finite velX
        // whose square overflows); rows 0 and 4 are the same ordinary body.
        const float body[8] = {0.f, 0.2f, -10.f, 0.2f, 0.f, -1.4f, 0.f, -1.f};
        std::vector<float> in(5 * WATER_FORCE_INPUT_STRIDE), out(5 * WATER_FORCE_OUTPUT_STRIDE, 7.f), refused(5, 7.f);
        for (std::size_t r = 0; r < 5; ++r) std::copy(body, body + 8, in.begin() + static_cast<std::ptrdiff_t>(r * 8));
        in[1 * 8 + 1] = kNaN;
        in[2 * 8 + 3] = kInf;
        in[3 * 8 + 3] = 3e19f;
        const int status = computeWaterForcesBatch(P(in), P(out), P(refused), 5, 4.5f, 0.5f, 150.f, 1.2f, 0.47f, 1.05f,
                                                   0.7f, 12.5f, 0.12f, 2.4f);
        check(status == WS_PARTIAL, "forces: a batch with non-finite rows returns WS_PARTIAL");
        check(std::all_of(out.begin(), out.end(), [](float x) { return std::isfinite(x); }),
              "forces: no output float is non-finite");
        for (std::size_t r = 1; r <= 3; ++r) {
            check(refused[r] == 1.f, "forces: a refused row is flagged");
            check(std::all_of(out.begin() + static_cast<std::ptrdiff_t>(r * 8),
                              out.begin() + static_cast<std::ptrdiff_t>(r * 8 + 8), [](float x) { return x == 0.f; }),
                  "forces: a refused row is zeros");
        }
        check(refused[0] == 0.f && refused[4] == 0.f, "forces: ordinary rows are not flagged");
        std::vector<float> one(WATER_FORCE_OUTPUT_STRIDE);
        std::vector<float> oneIn(body, body + 8);
        requireOk(computeWaterForcesBatch(P(oneIn), P(one), 0, 1, 4.5f, 0.5f, 150.f, 1.2f, 0.47f, 1.05f, 0.7f, 12.5f,
                                          0.12f, 2.4f),
                  "computeWaterForcesBatch (one ordinary row, no flag plane)");
        check(std::memcmp(one.data(), out.data(), sizeof(float) * 8) == 0 &&
                  std::memcmp(one.data(), out.data() + 32, sizeof(float) * 8) == 0,
              "forces: ordinary rows of a partial batch are bit-identical to a clean call");
        std::vector<float> guard(5 * WATER_FORCE_OUTPUT_STRIDE, 7.f);
        requireRejected(computeWaterForcesBatch(P(oneIn), P(guard), 0, 1, 4.5f, 0.5f, 150.f, 1.2f, 0.47f, 1.05f, 0.7f,
                                                kNaN, 0.12f, 2.4f),
                        "computeWaterForcesBatch (NaN config)");
        check(std::all_of(guard.begin(), guard.end(), [](float x) { return x == 7.f; }),
              "forces: a non-finite config writes nothing");

        // applySWEEvent: finite but past the authored range is WS_BAD_ARG, writes nothing.
        constexpr int kW = 12;
        constexpr int kZ = 10;
        std::vector<float> h(kW * kZ, 0.f), u(kW * kZ, 0.f), w(kW * kZ, 0.f), b(kW * kZ, 0.f);
        const auto event = [&](int kind, float cz, float radius, float strength, float dt) {
            return applySWEEvent(P(h), P(u), P(w), P(b), kW, kZ, 0.5f, 0.f, 0.f, 1.2f, kind, 3.f, cz, radius, strength,
                                 dt);
        };
        const auto finiteField = [&]() {
            for (const auto* v : {&h, &u, &w, &b}) {
                if (!std::all_of(v->begin(), v->end(), [](float x) { return std::isfinite(x); })) return false;
            }
            return true;
        };
        const auto still = [&]() {
            for (const auto* v : {&h, &u, &w, &b}) {
                if (!std::all_of(v->begin(), v->end(), [](float x) { return x == 0.f; })) return false;
            }
            return true;
        };
        bool bad = true;
        for (int kind = 0; kind <= 4; ++kind) {
            bad = bad && event(kind, 3e38f, 3e38f, 1.f, 0.016f) == WS_BAD_ARG;  // the #575 probe
            bad = bad && event(kind, 2.f, SWE_EVENT_MAX_RADIUS * 1.01f, 1.f, 0.016f) == WS_BAD_ARG;
            bad = bad && event(kind, 2.f, 3.f, SWE_EVENT_MAX_STRENGTH * 1.01f, 0.016f) == WS_BAD_ARG;
            bad = bad && event(kind, 2.f, 3.f, 1.f, SWE_EVENT_MAX_DT * 1.01f) == WS_BAD_ARG;
            bad = bad && event(kind, 2.f, 3.f, 3e38f, 3e38f) == WS_BAD_ARG;
        }
        check(bad && still(), "swe: applySWEEvent past SWE_EVENT_MAX_* returns WS_BAD_ARG and writes nothing");
        bool atMax = true;
        for (int kind = 0; kind <= 4; ++kind) {
            atMax = atMax && event(kind, 2.f, SWE_EVENT_MAX_RADIUS, SWE_EVENT_MAX_STRENGTH, SWE_EVENT_MAX_DT) == WS_OK;
            atMax =
                atMax && event(kind, 3e38f, SWE_EVENT_MAX_RADIUS, SWE_EVENT_MAX_STRENGTH, SWE_EVENT_MAX_DT) == WS_OK;
        }
        check(atMax && finiteField(), "swe: applySWEEvent at the maxima (even far away) is WS_OK and finite");
    }

    // ------------------------------------------------------------------
    // Untrusted-input sentinels (#502): every entry point that takes a heap
    // pointer or a JS extent returns early, writing nothing, on a null pointer
    // or an out-of-range count / extent. Each rejected call below would write
    // through null or past `guard` if it got that far (ASan catches it under
    // test:native:sanitize); the 7.f fill proves nothing was written.
    // ------------------------------------------------------------------
    {
        const auto at = [](auto& v) { return reinterpret_cast<uintptr_t>(v.data()); };
        const auto untouched = [](const std::vector<float>& v) {
            return std::all_of(v.begin(), v.end(), [](float x) { return x == 7.f; });
        };
        std::vector<float> src(16, 1.f);
        std::vector<float> guard(16, 7.f);
        std::vector<uint32_t> bins(256, 7u);
        const auto binsUntouched = [&bins] {
            return std::all_of(bins.begin(), bins.end(), [](uint32_t x) { return x == 7u; });
        };

        requireRejected(reduceF32Grid(at(src), 4, 0), "reduceF32Grid");
        requireRejected(reduceF32Grid(0, 4, at(guard)), "reduceF32Grid");
        requireRejected(reduceF32Grid(at(src), -1, at(guard)), "reduceF32Grid");
        requireRejected(reduceF32Grid(at(src), WS_MAX_ELEMENTS + 1, at(guard)), "reduceF32Grid");
        check(untouched(guard), "chores: reduceF32Grid rejects null / negative / oversized");
        requireOk(reduceF32Grid(0, 0, at(guard)), "reduceF32Grid");
        check(guard[0] == 0.f && guard[1] == 0.f && guard[2] == 0.f && guard[3] == 7.f,
              "chores: reduceF32Grid of an empty grid writes zeros");
        std::fill(guard.begin(), guard.end(), 7.f);

        requireRejected(histogramF32(at(src), 4, 0.f, 1.f, 0), "histogramF32");
        requireRejected(histogramF32(0, 4, 0.f, 1.f, at(bins)), "histogramF32");
        requireRejected(histogramF32(at(src), -3, 0.f, 1.f, at(bins)), "histogramF32");
        requireRejected(lumaHistogramU8(0, 4, at(bins)), "lumaHistogramU8");
        requireRejected(lumaHistogramU8(at(src), -1, at(bins)), "lumaHistogramU8");
        requireRejected(lumaHistogramU8(at(src), WS_MAX_ELEMENTS + 1, at(bins)), "lumaHistogramU8");
        check(binsUntouched(), "chores: histograms reject null / negative / oversized");

        requireRejected(downsampleF32(0, 4, 4, at(guard), 2, 2), "downsampleF32");
        requireRejected(downsampleF32(at(src), 4, 4, 0, 2, 2), "downsampleF32");
        requireRejected(downsampleF32(at(src), -4, 4, at(guard), 2, 2), "downsampleF32");
        requireRejected(downsampleF32(at(src), 4, 0, at(guard), 2, 2), "downsampleF32");
        requireRejected(downsampleF32(at(src), SWE_MAX_GRID_EXTENT + 1, 1, at(guard), 2, 2), "downsampleF32");
        requireRejected(downsampleF32(at(src), 4, 4, at(guard), SWE_MAX_GRID_EXTENT + 1, 1), "downsampleF32");
        check(untouched(guard), "chores: downsampleF32 rejects null / non-positive / oversized");
        requireOk(downsampleF32(at(src), 4, 4, at(guard), 0, -2), "downsampleF32");
        check(guard[0] == 1.f && guard[1] == 7.f, "chores: downsampleF32 clamps a non-positive destination to 1x1");
        std::fill(guard.begin(), guard.end(), 7.f);

        requireRejected(blurSeparableF32(0, at(guard), 4, 4), "blurSeparableF32");
        requireRejected(blurSeparableF32(at(src), 0, 4, 4), "blurSeparableF32");
        requireRejected(blurSeparableF32(at(src), at(guard), -4, 4), "blurSeparableF32");
        requireRejected(blurSeparableF32(at(src), at(guard), 4, 0), "blurSeparableF32");
        requireRejected(blurSeparableF32(at(src), at(guard), SWE_MAX_GRID_EXTENT + 1, 1), "blurSeparableF32");
        check(untouched(guard), "chores: blurSeparableF32 rejects null / non-positive / oversized");

        check(computeWaterForcesBatch(at(src), at(guard), 0, WATER_FORCE_MAX_SAMPLES + 1, 4.5f, 0.5f, 150.f, 1.2f,
                                      0.47f, 1.05f, 0.7f, 0.f, 0.f, 2.4f) == WS_REJECTED &&
                  computeWaterForcesBatch(at(src), at(guard), 0, -1, 4.5f, 0.5f, 150.f, 1.2f, 0.47f, 1.05f, 0.7f, 0.f,
                                          0.f, 2.4f) == WS_REJECTED,
              "forces: a negative / oversized batch returns WS_REJECTED");
        check(untouched(guard), "forces: computeWaterForcesBatch rejects negative / oversized counts");
        check(blurSeparableF32(0, at(guard), 4, 4) == WS_REJECTED && reduceF32Grid(0, 4, at(guard)) == WS_REJECTED,
              "chores: rejected calls return WS_REJECTED");

        std::vector<float> storage(16, 7.f);
        requireRejected(
            routeReach(at(src), at(src), at(src), ROUTING_MAX_SEGMENTS + 1, 1.f, 1.f, at(storage), at(guard)),
            "routeReach");
        requireRejected(routeReach(at(src), at(src), at(src), -2, 1.f, 1.f, at(storage), at(guard)), "routeReach");
        requireRejected(
            routeReachSteady(at(src), at(src), at(src), ROUTING_MAX_SEGMENTS + 1, 1.f, at(storage), at(guard)),
            "routeReachSteady");
        requireRejected(routeReachTravelTime(at(src), at(src), at(src), ROUTING_MAX_SEGMENTS + 1, 1.f, at(guard)),
                        "routeReachTravelTime");
        check(untouched(guard) && untouched(storage), "routing: oversized / negative chains are rejected");
        check(routeReach(at(src), at(src), at(src), -2, 1.f, 1.f, at(storage), at(guard)) == WS_REJECTED &&
                  routeReachTravelTime(at(src), at(src), at(src), ROUTING_MAX_SEGMENTS + 1, 1.f, at(guard)) ==
                      WS_REJECTED,
              "routing: rejected chains return WS_REJECTED");

        check(allocateParticleSoA(PARTICLE_MAX_CAPACITY + 1) == 0, "particles: oversized capacity is rejected");
        check(allocateParticleSoA(-1) == 0, "particles: negative capacity is rejected");
        uint32_t seedOut = 42u;
        check(stepWaterfallParticles(at(guard), PARTICLE_MAX_CAPACITY + 1, 4, 0.1f, 1.f, 1.f, 1.f, 42u,
                                     seedAt(seedOut)) == WS_REJECTED &&
                  seedOut == 42u && untouched(guard),
              "particles: oversized capacity steps nothing");
        check(allocateGrid(0) == 0 && allocateGrid(-5) == 0, "swe: allocateGrid(<= 0) returns 0");
        // wasm32 size_t: emmalloc's calloc does not check num * size, so
        // the cap and the overflow check must hold in a 32-bit size_t too.
        check(allocBytes<uint32_t>(1 << 30, 4u) == 0, "allocBytes: 2^30 floats are rejected in a 32-bit size_t");
        check(allocBytes<uint32_t>(WS_MAX_ELEMENTS + 1, 4u) == 0, "allocBytes: past WS_MAX_ELEMENTS is rejected");
        check(allocBytes<uint32_t>(WS_MAX_ELEMENTS, 1u << 9) == 0,
              "allocBytes: a product past 2^32 is rejected, not wrapped");
        check(allocBytes<uint32_t>(128 * 80, 4u) == 128u * 80u * 4u, "allocBytes: an SWE grid is its byte count");
        check(allocateGrid(1 << 30) == 0 && allocateGrid(WS_MAX_ELEMENTS + 1) == 0,
              "swe: allocateGrid rejects counts past WS_MAX_ELEMENTS");
    }

    // ------------------------------------------------------------------
    // packSurfaceField (#533): the 4-wide interior groups equal the stencil
    // written out per cell, bit for bit, at every width that exercises a path
    // (1, 2, 3: scalar only; 6: one group; 9: a ragged overlapping group).
    // ------------------------------------------------------------------
    {
        constexpr float kHs = 1.f;
        constexpr float kDxs = 0.75f;
        bool exact = true;
        for (const int width : {1, 2, 3, 5, 6, 9, 13}) {
            for (const int height : {1, 2, 4}) {
                const std::size_t cells = static_cast<std::size_t>(width) * static_cast<std::size_t>(height);
                std::vector<float> h(cells), u(cells), w(cells), b(cells), out(cells * 4, -7.f);
                uint32_t seed = 0x2545f491u + static_cast<uint32_t>(width * 31 + height);
                for (std::size_t i = 0; i < cells; ++i) {
                    h[i] = static_cast<float>(native_digest::xorshift(seed) % 2001u) * 1e-4f - 0.1f;
                    u[i] = static_cast<float>(native_digest::xorshift(seed) % 2001u) * 1e-3f - 1.f;
                    w[i] = static_cast<float>(native_digest::xorshift(seed) % 2001u) * 1e-3f - 1.f;
                    // Every fifth cell is dry (bed above the surface).
                    b[i] = i % 5 == 0 ? 1.5f : static_cast<float>(native_digest::xorshift(seed) % 501u) * 1e-3f;
                }
                const auto P = [](auto& v) { return reinterpret_cast<uintptr_t>(v.data()); };
                check(packSurfaceField(P(h), P(u), P(w), P(b), width, height, kHs, kDxs, P(out)) == WS_OK,
                      "packSurfaceField: valid input returns WS_OK");
                for (int z = 0; z < height; ++z) {
                    for (int x = 0; x < width; ++x) {
                        const std::size_t i = static_cast<std::size_t>(z * width + x);
                        const float depth = std::max(0.f, (kHs + h[i]) - b[i]);
                        float div = 0.f;
                        if (depth > SWE_DRY_DEPTH) {
                            const int xLo = x > 0 ? x - 1 : x;
                            const int xHi = x < width - 1 ? x + 1 : x;
                            const int zLo = z > 0 ? z - 1 : z;
                            const int zHi = z < height - 1 ? z + 1 : z;
                            const float spanX = static_cast<float>(xHi - xLo) * kDxs;
                            const float spanZ = static_cast<float>(zHi - zLo) * kDxs;
                            if (spanX > 0.f)
                                div += (u[static_cast<std::size_t>(z * width + xHi)] -
                                        u[static_cast<std::size_t>(z * width + xLo)]) /
                                       spanX;
                            if (spanZ > 0.f)
                                div += (w[static_cast<std::size_t>(zHi * width + x)] -
                                        w[static_cast<std::size_t>(zLo * width + x)]) /
                                       spanZ;
                        }
                        const float want[4] = {u[i], w[i], depth, div};
                        for (int c = 0; c < 4; ++c) {
                            exact = exact && std::memcmp(&out[i * 4 + static_cast<std::size_t>(c)], &want[c],
                                                         sizeof(float)) == 0;
                        }
                    }
                }
            }
        }
        check(exact, "packSurfaceField: SIMD groups == the per-cell stencil, bit for bit");
        std::vector<float> one(4), guard4(4, 3.f);
        const auto P = [](auto& v) { return reinterpret_cast<uintptr_t>(v.data()); };
        check(packSurfaceField(P(one), P(one), P(one), 0, 1, 1, kHs, 0.f, P(guard4)) == WS_REJECTED &&
                  packSurfaceField(P(one), P(one), 0, 0, 1, 1, kHs, kDxs, P(guard4)) == WS_REJECTED &&
                  packSurfaceField(P(one), P(one), P(one), 0, 1, 1, std::numeric_limits<float>::quiet_NaN(), kDxs,
                                   P(guard4)) == WS_REJECTED &&
                  guard4 == std::vector<float>(4, 3.f),
              "packSurfaceField: bad dx / null plane / NaN H is rejected and writes nothing");
        check(packSurfaceField(P(one), P(one), P(one), 0, 1, 1, kHs, kDxs, P(guard4)) == WS_OK && guard4[2] == kHs,
              "packSurfaceField: bPtr 0 is a flat bed");
    }

    // ------------------------------------------------------------------
    // The river voice (river_voice.cpp, watershed_voice.wasm): the ABI's
    // refusals, silence without frames, the Minnaert law, and that the SWE
    // state — not a preset — is what changes the sound.
    // ------------------------------------------------------------------
    {
        using Frame = std::array<float, VOICE_FRAME_FLOATS>;
        const auto F = [](Frame& f) { return reinterpret_cast<uintptr_t>(f.data()); };
        const auto P = [](std::vector<float>& v) { return reinterpret_cast<uintptr_t>(v.data()); };
        const float nan = std::numeric_limits<float>::quiet_NaN();

        checkClose(minnaertFrequency(1e-3f), 3283.26f, 1e-4f, "voice: Minnaert 1 mm bubble ~3.28 kHz");
        checkClose(minnaertFrequency(3e-3f), 1094.42f, 1e-4f, "voice: Minnaert 3 mm bubble ~1.09 kHz");

        check(createVoice(4000.f, 1) == 0 && createVoice(400000.f, 1) == 0 && createVoice(nan, 1) == 0,
              "voice: createVoice refuses a rate outside [8 kHz, 192 kHz] or NaN");
        check(allocateVoiceBuffer(0) == 0 && allocateVoiceBuffer(VOICE_MAX_RENDER_FRAMES + 1) == 0,
              "voice: allocateVoiceBuffer refuses an empty or oversized block");

        const uintptr_t v = createVoice(48000.f, 7);
        check(v != 0, "voice: createVoice at 48 kHz");
        std::vector<float> L(512, 9.f), R(512, 9.f);
        Frame f{};
        requireRejected(pushVoiceFrame(0, F(f)), "voice: pushVoiceFrame null voice");
        requireRejected(pushVoiceFrame(v, 0), "voice: pushVoiceFrame null frame");
        requireRejected(renderVoice(0, P(L), P(R), 128), "voice: renderVoice null voice");
        requireRejected(renderVoice(v, 0, P(R), 128), "voice: renderVoice null channel");
        requireRejected(renderVoice(v, P(L), P(R), -1), "voice: renderVoice negative count");
        check(renderVoice(v, P(L), P(R), VOICE_MAX_RENDER_FRAMES + 1) == WS_BAD_ARG,
              "voice: renderVoice past VOICE_MAX_RENDER_FRAMES is WS_BAD_ARG");
        check(L[0] == 9.f && R[0] == 9.f, "voice: a refused render writes nothing");
        requireOk(renderVoice(v, P(L), P(R), 0), "voice: renderVoice 0 frames");

        requireOk(renderVoice(v, P(L), P(R), 512), "voice: render before any frame");
        check(std::all_of(L.begin(), L.end(), [](float x) { return x == 0.f; }) &&
                  std::all_of(R.begin(), R.end(), [](float x) { return x == 0.f; }),
              "voice: no frame yet is exact silence");

        f[0] = nan;
        requireRejected(pushVoiceFrame(v, F(f)), "voice: a NaN dt is WS_REJECTED");
        f[0] = 1.f / 64.f;
        f[VOICE_FRAME_HEADER + 3] = std::numeric_limits<float>::infinity();
        requireRejected(pushVoiceFrame(v, F(f)), "voice: an infinite Froude number is WS_REJECTED");
        f[VOICE_FRAME_HEADER + 3] = 101.f;
        check(pushVoiceFrame(v, F(f)) == WS_BAD_ARG, "voice: a Froude number past 100 is WS_BAD_ARG");
        f[VOICE_FRAME_HEADER + 3] = 0.f;
        f[0] = 2.f;
        check(pushVoiceFrame(v, F(f)) == WS_BAD_ARG, "voice: a dt past VOICE_FRAME_MAX_DT is WS_BAD_ARG");
        requireOk(renderVoice(v, P(L), P(R), 512), "voice: render after refused frames");
        check(std::all_of(L.begin(), L.end(), [](float x) { return x == 0.f; }),
              "voice: refused frames leave the voice silent");
        destroyVoice(v);
        destroyVoice(0);

        // One water, three states: the same voice fed the digest's pool,
        // rapids and plunge frames for a second each. The Froude number tilts
        // the turbulence bright, breaking fronts spawn bubbles, the louder side
        // is the side with the white water.
        struct Heard {
            VoiceProbe probe;
            double rmsL, rmsR;
        };
        const auto listen = [&](int k) {
            const uintptr_t voice = createVoice(48000.f, 11);
            Frame frame{};
            std::vector<float> l(750), r(750);
            double sl = 0.0, sr = 0.0;
            for (int i = 0; i < 64; ++i) {
                (void)voice_digest::frameAt(k, frame);
                requireOk(pushVoiceFrame(voice, F(frame)), "voice: scenario frame");
                requireOk(renderVoice(voice, P(l), P(r), 750), "voice: scenario render");
                if (i < 32) continue;
                for (std::size_t j = 0; j < l.size(); ++j) {
                    sl += static_cast<double>(l[j]) * static_cast<double>(l[j]);
                    sr += static_cast<double>(r[j]) * static_cast<double>(r[j]);
                }
            }
            const Heard heard{probeVoice(voice), std::sqrt(sl / (32.0 * 750.0)), std::sqrt(sr / (32.0 * 750.0))};
            destroyVoice(voice);
            return heard;
        };
        const Heard pool = listen(10);
        const Heard rapids = listen(45);
        const Heard plunge = listen(65);
        const auto tilt = [](const VoiceProbe& p, int side) {
            const std::span<const float> t(p.turbulence);
            const auto at = static_cast<std::size_t>(side * 4);
            return (t[at + 2] + t[at + 3]) / (t[at] + t[at + 1] + 1e-6f);
        };
        check(tilt(rapids.probe, 0) > 2.f * tilt(pool.probe, 0),
              "voice: supercritical rapids tilt the turbulence brighter than a pool");
        check(pool.probe.bubblesSpawned == 0 && rapids.probe.bubblesSpawned > 100,
              "voice: a still pool spawns no bubbles, breaking rapids spawn many");
        check(pool.probe.grainDepth[0] > 0.5f && rapids.probe.grainDepth[0] < 0.2f,
              "voice: deep sparse grains in a pool, dense shallow grains in rapids");
        check(rapids.rmsL > 3.0 * pool.rmsL, "voice: rapids are louder than a pool");
        check(plunge.rmsR > 1.5 * plunge.rmsL && rapids.rmsL > rapids.rmsR,
              "voice: the side with the white water is the louder channel");
        check(plunge.probe.bubbleRate[1] > plunge.probe.bubbleRate[0],
              "voice: bubbles spawn on the plunge's breaking side");

        // A worst-case frame: every field at the top of its range, every
        // splash at once. The pool holds; every sample is finite and in [-1, 1].
        {
            const uintptr_t loud = createVoice(192000.f, 3);
            Frame max{};
            max[0] = 1.f;
            max[1] = 1e6f;
            max[2] = 1e-3f;
            max[3] = 1e4f;
            max[4] = 1e4f;
            max[5] = -100.f;
            max[6] = 1.f;
            max[7] = 1000.f;
            for (std::size_t b = 0; b < VOICE_BANDS; ++b) {
                const std::size_t at = VOICE_FRAME_HEADER + b * VOICE_BAND_STRIDE;
                max[at] = 1.f;
                max[at + 1] = 100.f;
                max[at + 2] = 100.f;
                max[at + 3] = 100.f;
                max[at + 4] = 1.f;
                max[at + 5] = 100.f;
                max[at + 6] = (b % 2) != 0 ? 1000.f : -1000.f;
            }
            std::vector<float> l(VOICE_MAX_RENDER_FRAMES), r(VOICE_MAX_RENDER_FRAMES);
            bool bounded = true;
            int most = 0;
            for (int i = 0; i < 24; ++i) {
                requireOk(pushVoiceFrame(loud, F(max)), "voice: the worst-case frame is in range");
                requireOk(renderVoice(loud, P(l), P(r), VOICE_MAX_RENDER_FRAMES), "voice: worst-case render");
                for (std::size_t j = 0; j < l.size(); ++j) {
                    bounded = bounded && std::isfinite(l[j]) && std::isfinite(r[j]) && std::abs(l[j]) <= 1.f &&
                              std::abs(r[j]) <= 1.f;
                }
                most = std::max(most, probeVoice(loud).activeBubbles);
            }
            check(bounded, "voice: every sample of the worst case is finite and in [-1, 1]");
            check(most <= VOICE_MAX_BUBBLES && most > VOICE_MAX_BUBBLES / 2,
                  "voice: the bubble pool fills under a splash storm and never overflows");
            requireOk(resetVoice(loud), "voice: resetVoice");
            requireOk(renderVoice(loud, P(l), P(r), 256), "voice: render after reset");
            check(std::all_of(l.begin(), l.begin() + 256, [](float x) { return x == 0.f; }) &&
                      probeVoice(loud).activeBubbles == 0,
                  "voice: reset is silence now, the bubbles gone");
            requireRejected(resetVoice(0), "voice: resetVoice null voice");
            destroyVoice(loud);
        }

        // Same seed, same frames: the same bits; another seed: other noise.
        {
            std::vector<float> a, b, c, d;
            (void)voice_digest::render(a, b);
            (void)voice_digest::render(c, d);
            check(a == c && b == d, "voice: one seed and one frame sequence render one buffer");
        }
    }

    // ------------------------------------------------------------------
    // Bit-exact digests (native_digest.h): the same numbers gate the shipped
    // wasm in nativeDigest.integration.test.ts, so host == wasm bit for bit.
    // ------------------------------------------------------------------
    {
        const uint32_t swe = native_digest::sweDigest();
        const uint32_t routing = native_digest::routingDigest();
        const uint32_t tide = native_digest::tideDigest();
        std::vector<float> voiceL, voiceR;
        const uint32_t voice = voice_digest::render(voiceL, voiceR);
        if (std::getenv("WATERSHED_PRINT_DIGESTS") != nullptr) {
            std::printf("inline constexpr uint32_t kSweDigest = 0x%08xu;\n", swe);
            std::printf("inline constexpr uint32_t kRoutingDigest = 0x%08xu;\n", routing);
            std::printf("inline constexpr uint32_t kTideDigest = 0x%08xu;\n", tide);
            std::printf("inline constexpr uint32_t kVoiceDigest = 0x%08xu;  // voice_digest.h\n", voice);
        }
        const auto digest = [](uint32_t got, uint32_t want, const char* what) {
            if (got != want) {
                std::fprintf(stderr, "FAIL  %s digest: 0x%08x, native_digest.h says 0x%08x\n", what, got, want);
                ++g_failures;
            }
        };
        // Routing (powf / expf) goes through the host libm: the digest is
        // glibc's, which agrees with the wasm's musl on this scenario.
        // Elsewhere (macOS libm) only SWE is libm-free.
        digest(swe, native_digest::kSweDigest, "swe");
        // The tide stage is a polynomial and the step is the SWE's own: libm-free.
        digest(tide, native_digest::kTideDigest, "tide");
        // The voice is libm-free (river_voice.h): checked on every host.
        digest(voice, voice_digest::kVoiceDigest, "voice (voice_digest.h)");
#if defined(__GLIBC__)
        digest(routing, native_digest::kRoutingDigest, "routing");
#else
        std::printf("note: the routing digest is checked on glibc hosts only\n");
#endif
    }

    if (g_failures != 0) {
        std::fprintf(stderr, "watershed_host_smoke: %d failure(s)\n", g_failures);
        return 1;
    }
    std::printf("watershed_host_smoke ok\n");
    return 0;
}
