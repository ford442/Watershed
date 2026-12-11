/**
 * routing.h — 1D channel routing along the campaign chain (ABI 10, additive; lateral inflow ABI 14;
 * the tide at the mouth ABI 19).
 *
 * The SWE window is ~24 m of river. Upstream of it sits the rest of the basin
 * (glacial → lumber → meander → hydro → delta), which this module reduces to
 * one number per segment: the discharge Q (m³/s) leaving it. A launch-hour
 * hydrograph enters at the chain head and is carried down with a travel time,
 * and the routed discharge at the player's segment sets the SWE window's
 * upstream edge (`stepShallowWaterInflow`, swe.h). It is not a second 2D grid.
 *
 * Scheme — kinematic storage: each segment is ROUTING_SUBREACHES reservoirs in
 * series. A reservoir of length l holds the kinematic-wave storage
 *
 *     S = l · Q / c(Q),   c = (5/3) V,   V from Manning on a wide rectangle,
 *
 * so S ∝ Q^0.6 and a crest travels at the kinematic celerity, faster than the
 * water under it. Each step freezes K = S / Q for the step and integrates the
 * linear reservoir dS/dt = I − S/K exactly, which is unconditionally stable for
 * any dt and returns exactly the volume it does not keep:
 *
 *     outflow volume = I·dt − (S' − S)
 *
 * Volume is therefore conserved to float round-off; the cascade diffuses a
 * step (it may flatten a pulse) but never gains volume.
 *
 * Arrays are caller-owned WASM heap floats (allocateGrid), like the SWE grid:
 *   lengths[nSeg]   segment length along the centreline (m)
 *   slopes[nSeg]    bed slope (m/m), clamped here to [ROUTING_MIN_SLOPE, ROUTING_MAX_SLOPE]
 *   widths[nSeg]    wetted width (m)
 *   storage[nSeg * ROUTING_SUBREACHES]   reservoir state (m³), owned by routeReach
 *
 * The routeReach* entry points return WS_OK, or WS_REJECTED (nothing written)
 * for a null plane, nSeg outside [1, ROUTING_MAX_SEGMENTS], or (routeReach /
 * routeReachLateral) a dt below ROUTING_MIN_DT or not finite.
 *   outflow[nSeg]   mean discharge leaving each segment over the last step (m³/s)
 *   lateral[nSeg]   routeReachLateral only: discharge joining each segment (m³/s)
 *
 * Host-clean; bindings.cpp exports the C ABI (ws_*).
 */

#ifndef WATERSHED_ROUTING_H
#define WATERSHED_ROUTING_H

#include "common.h"
#include <cstdint>

// ROUTING_SUBREACHES (4 reservoirs per segment: more sharpen the front; 4
// keeps a ~100 m segment's lag crisp) is an ABI constant: abi.def.
/**
 * Largest chain any routing entry point accepts (#502); more is a no-op, so
 * nSeg * ROUTING_SUBREACHES cannot overflow. A campaign chain is ~100 segments.
 */
inline constexpr int ROUTING_MAX_SEGMENTS = 1 << 16;
/** Manning roughness of a cobble mountain channel (s/m^(1/3)). */
inline constexpr float ROUTING_MANNING_N = 0.035f;
/** Slope clamp: a pond is not flat to the solver, a waterfall is not a free fall. */
inline constexpr float ROUTING_MIN_SLOPE = 0.002f;
inline constexpr float ROUTING_MAX_SLOPE = 0.25f;
/** Discharge floor for the reservoir time constant, so an empty reach has a finite K. */
inline constexpr float ROUTING_MIN_DISCHARGE = 1e-3f;
/**
 * Shortest step routeReach[Lateral] takes (s); anything shorter, NaN or inf is
 * a no-op. The outflow is a volume over dt, so a denormal dt overflowed it to
 * inf; a frame is ~1e-2 s and nothing routes in a microsecond.
 */
inline constexpr float ROUTING_MIN_DT = 1e-6f;
/** Stage → discharge rating exponent (Manning, wide channel: y ∝ Q^0.6). */
inline constexpr float ROUTING_RATING_EXPONENT = 0.6f;

/** Upstream-edge state handed to the SWE window for one routed discharge. */
struct RoutedEdge {
    /** Free-surface perturbation at the edge (m) — the swe.h `h` convention. */
    float eta;
    /** Downstream (−Z) speed of the simple wave carrying that stage in (m/s), over a zero bed. */
    float speed;
};

/** Kinematic-wave celerity (m/s) for discharge Q in a segment of the given width and slope. */
[[nodiscard]] float routingCelerity(float Q, float width, float slope);

/** Fill storage / outflow with the steady state that carries Q through every segment. */
[[nodiscard]] int routeReachSteady(uintptr_t lengthsPtr, uintptr_t slopesPtr, uintptr_t widthsPtr, int nSeg, float Q,
                                   uintptr_t storagePtr, uintptr_t outflowPtr);

/**
 * Advance the chain by dt seconds with `inflowQ` entering the head segment.
 * Reservoirs are visited upstream → downstream, so a step's outflow feeds the
 * next reservoir as its mean inflow over the same step.
 */
[[nodiscard]] int routeReach(uintptr_t lengthsPtr, uintptr_t slopesPtr, uintptr_t widthsPtr, int nSeg, float inflowQ,
                             float dt, uintptr_t storagePtr, uintptr_t outflowPtr);

/**
 * routeReach with lateral inflow (ABI 14): lateral[nSeg] (m³/s, ≥ 0) joins
 * each segment at its top, on top of whatever the segment upstream sends —
 * rain over reach k feeds reach k now and the reaches below it with the
 * routed lag, never the reaches above. Volume balance counts it:
 *
 *     Σ (inflowQ + Σ lateral) · dt = Σ outflow[nSeg−1] · dt + ΔS
 *
 * All-zero lateral is routeReach bit for bit (routeReach calls this with none).
 */
[[nodiscard]] int routeReachLateral(uintptr_t lengthsPtr, uintptr_t slopesPtr, uintptr_t widthsPtr, int nSeg,
                                    float inflowQ, uintptr_t lateralPtr, float dt, uintptr_t storagePtr,
                                    uintptr_t outflowPtr);

/**
 * Cumulative kinematic travel time (s) from the chain head to the downstream
 * end of each segment, for a steady discharge Q. lag[k] is the routed delay a
 * change at the head takes to reach segment k's outflow.
 */
[[nodiscard]] int routeReachTravelTime(uintptr_t lengthsPtr, uintptr_t slopesPtr, uintptr_t widthsPtr, int nSeg,
                                       float Q, uintptr_t lagPtr);

/**
 * Edge state for a routed discharge, relative to the reference discharge Qref
 * the window's still water H stands for:
 *
 *     eta   = H · ((Q / Qref)^0.6 − 1)            (Manning rating)
 *     speed = 2 · (√(g(H + eta)) − √(gH))          (simple wave into still water)
 *
 * Q == Qref gives exactly (0, 0), so a reference-flow hour leaves the window
 * at rest. eta is clamped to [−0.9 H, 2 H].
 */
[[nodiscard]] RoutedEdge routedEdgeState(float Q, float Qref, float H, float g);

/**
 * The tide at the chain's mouth (ABI 19): the stage (m, the swe.h `h` datum)
 * the sea holds the river's downstream end at, `hourOfDay` hours after
 * midnight, for a tide of `amplitude` metres either side of mean level, one
 * cycle every `periodHours`, high water at `phaseHour`:
 *
 *     eta = amplitude · cos(2π (hourOfDay − phaseHour) / periodHours)
 *
 * The SWE window holds its downstream edge at this stage on a tidal segment
 * (stepShallowWaterTidal, swe.h): a high tide backs the river up and slows it,
 * a low tide drains it. The chain itself is kinematic — information only runs
 * downstream — so the tide is a boundary of the window, never a term of
 * routeReach: it changes no discharge, only where the water stands.
 *
 * The cosine is a fixed polynomial (no libm transcendental), so the host and
 * the wasm agree bit for bit. Amplitude ≤ 0, a period under
 * ROUTING_TIDE_MIN_PERIOD_HOURS, or any non-finite argument is exactly 0: a
 * map without a tide never moves. Amplitude is clamped to
 * ROUTING_TIDE_MAX_AMPLITUDE (abi.def). |eta| ≤ amplitude.
 */
[[nodiscard]] float routingDownstreamStage(float hourOfDay, float amplitude, float periodHours, float phaseHour);

#endif  // WATERSHED_ROUTING_H
