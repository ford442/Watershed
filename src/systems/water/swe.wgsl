// swe.wgsl — WGSL twin of emscripten/swe.cpp (stepShallowWater[Inflow] + applySWEEvent + scrollShallowWater)
// and chores.cpp packSurfaceField, ABI 17.
//
// Same numerics, not a new water sim: Audusse hydrostatic reconstruction + HLL
// flux, transmissive boundaries, wetting/drying, CFL clamp, velocity damping.
// With `edgeActive` set the upstream (high-row) edge takes the routed stage
// `edgeEta` through the same characteristic ghost as stepShallowWaterInflow;
// with `tideActive` (ABI 19) the downstream (row 0) edge is held at the tide
// stage `downEta`, as stepShallowWaterTidal.
// Field conventions are the ABI in swe.h — `h` is the free-surface perturbation
// η (0 at rest), `b` the bed above the channel-floor datum, depth = H + η − b.
// All fields are f32 SoA, row-major, index = z * width + x.
//
// ABI 17 (#533), as in swe.cpp:
//   - Sub-cycling. One step() is up to kMaxSubsteps CFL sub-steps, each
//     re-lifted from the state the previous one wrote back, each taking
//     min(remaining, CFL·dx / maxWaveSpeed) — or all of `remaining` over an
//     all-dry grid. The host encodes the sub-steps unconditionally (it cannot
//     see the max without a readback), so the time left lives on the GPU in
//     `clock.remaining`: `lift` / `update` are complete no-ops once it reaches
//     0. They must be — an update at dt 0 is not the identity (u = (d·u)/d
//     round-trips), so "run it anyway with dt 0" would drift from the C++.
//   - Damping is exp(−dt·DAMPING_COEFF) (`expNeg`, the twin of common.h
//     sweExpNeg), not 1 − dt·k: multiplicative, so N sub-steps damp like one
//     step of their sum, and never negative.
//   - The lift reads η, u, w through `finiteOrZero`: a NaN / ±inf left in the
//     field reads as 0 instead of spreading two cells per step.
//
// The C++ scatters each face flux into both neighbours. Here every cell gathers
// its own four faces instead (no write races), in the order the C++ loops
// accumulate them — left x-face, right x-face, lower z-face, upper z-face — so
// the float sums round the same way. The Riemann solver stays scalar, as it
// does in the C++ (SIMD there is only lift / CFL max / damping).
//
// Buffers are packed so the kernels need three storage bindings — well inside
// even compatibility-mode limits (4 per stage):
//   field    [h | u | w | b]           4N f32, the simulation state (read back)
//   scratch  [d | d·u | d·w | —]       4N f32; before `add_surface` its first N
//                                       floats carry the splash delta; `scroll`
//                                       gathers all four field planes into it;
//                                       `pack_surface` writes the RGBA flow
//                                       plane into it (read back with the field)
//   clock    Clock (below)             the sub-step clock and the CFL max
//
// Entry points, one dispatch each. A step is
//   add_surface  h += scratch[0..N)      (queued splash disturbances; only when queued)
//   4 × { lift          (η,u,w) → (d, d·u, d·w) scratch + global max wave speed
//                       (plus the inflow ghost's speed on the upstream row when edgeActive,
//                        and the tide ghost's on row 0 when tideActive)
//         update        gather fluxes, apply, lower back to (η,u,w), damp
//         advance_clock remaining −= this sub-step's dt; max reset for the next lift }
//   settle_clock  owed += remaining (the sub-step cap's shortfall), remaining = 0
//   apply_events  authored hydro source terms (applySWEEvent), in authored order
// and, outside a step,
//   pack_surface  field → RGBA (u, w, depth, div) into scratch — encoded with the
//                 readback, so the plane always describes the field read back with it
//   scroll        whole-cell shift of h/u/w/b (scrollShallowWater) — runs between
//                 steps, before the bed refresh; the host copies scratch → field

const DRY_DEPTH: f32 = 1e-4;       // SWE_DRY_DEPTH (swe.cpp)
const CFL_NUMBER: f32 = 0.4;       // kCflNumber
const DAMPING_COEFF: f32 = 0.1;    // common.h
// sweExpNeg (common.h): Cody–Waite split of ln 2 — EXP_LN2_HI has 16
// significant bits, so k · EXP_LN2_HI is exact for the k < 2^8 the clamp allows.
const EXP_INV_LN2: f32 = 1.44269502;  // kInvLn2
const EXP_LN2_HI: f32 = 0.693145751953125;  // kLn2Hi
const EXP_LN2_LO: f32 = 1.42860677e-06;  // kLn2Lo
const EXP_MAX_ARG: f32 = 87.0;     // exp(−87) ≈ 1.6e-38, still a normal f32
const HYDRO_INFLOW_DOWNSTREAM: f32 = 0.5;
const HYDRO_VORTEX_SINK: f32 = 0.35;
const HYDRO_BRAID_LATERAL: f32 = 0.75;
const HYDRO_SURGE_RELAX: f32 = 6.0;
const HYDRO_SURGE_GRAVITY: f32 = 9.80665;
const HYDRO_KIND_SURGE: i32 = 4;

struct Params {
  width: u32,
  height: u32,
  count: u32,
  eventCount: u32,
  // The dt step() was asked for — documentation only: the solver integrates
  // `clock.remaining`, which the host seeds with this value.
  dt: f32,
  g: f32,
  dx: f32,
  // Still depth; `pack_surface` takes it as packSurfaceField's meanDepth.
  H: f32,
  originX: f32,
  originZ: f32,
  // `scroll` only (zero for every other entry point): how far the content moves
  // through the index frame, and the (η, u, w) an entering cell takes.
  shiftX: i32,
  shiftZ: i32,
  inflowEta: f32,
  inflowU: f32,
  inflowW: f32,
  _pad0: f32,
  // lift / update only: 1 = upstream edge driven by `edgeEta` (stepShallowWaterInflow),
  // 0 = every edge transmissive (stepShallowWater).
  edgeActive: u32,
  edgeEta: f32,
  // lift / update only (ABI 19): 1 = downstream (row 0) edge held at the tide
  // stage `downEta` (stepShallowWaterTidal), 0 = transmissive.
  tideActive: u32,
  downEta: f32,
};

// kind: 0 inflow, 1 vortex, 2 braid, 3 roughness, 4 surge (hydroEvents.ts HYDRO_KIND_*).
struct HydroEvent {
  kind: i32,
  cx: f32,
  cz: f32,
  radius: f32,
  strength: f32,
  dt: f32,
  _pad0: f32,
  _pad1: f32,
};

/** Events per dispatch; the host splits longer lists into several dispatches. */
const MAX_EVENTS: u32 = 32u;

struct EventBlock {
  items: array<HydroEvent, 32>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> field: array<f32>;
@group(0) @binding(2) var<storage, read_write> scratch: array<f32>;
// The sub-step clock. The host writes {0, dt} over (maxSpeedBits, remaining)
// before a step's submit and zeroes `owed` after each readback copy of it.
struct Clock {
  // CFL max wave speed of the current sub-step, as u32 bits (see `lift`).
  maxSpeedBits: atomic<u32>,
  // Simulated time the current step has still to integrate. Every sub-step
  // takes min(remaining, CFL) and subtracts it, so the last one leaves exactly 0.
  remaining: f32,
  // Shortfall (time asked for, not integrated) summed over every step since
  // the host last copied this word out — see WgslSweSim.ts `takeShortfall`.
  owed: f32,
  _pad: f32,
};

@group(0) @binding(3) var<storage, read_write> clock: Clock;
@group(0) @binding(4) var<uniform> events: EventBlock;

// Field / scratch accessors: SoA planes inside one buffer each.
fn hAt(i: u32) -> f32 { return field[i]; }
fn uAt(i: u32) -> f32 { return field[params.count + i]; }
fn wAt(i: u32) -> f32 { return field[2u * params.count + i]; }
fn bAt(i: u32) -> f32 { return field[3u * params.count + i]; }
fn setH(i: u32, v: f32) { field[i] = v; }
fn setU(i: u32, v: f32) { field[params.count + i] = v; }
fn setW(i: u32, v: f32) { field[2u * params.count + i] = v; }
fn setB(i: u32, v: f32) { field[3u * params.count + i] = v; }
fn dAt(i: u32) -> f32 { return scratch[i]; }
fn qxAt(i: u32) -> f32 { return scratch[params.count + i]; }
fn qzAt(i: u32) -> f32 { return scratch[2u * params.count + i]; }

const WORKGROUP: u32 = 64u;

// ── value guards ─────────────────────────────────────────────────────────────
// finiteOrZero (swe.cpp): a NaN or ±inf reads as 0. Tested on the exponent
// bits rather than with float compares, because WGSL lets a compiler assume
// floats are finite and fold `v != v`-style tests away.
fn finiteOrZero(v: f32) -> f32 {
  return select(v, 0.0, (bitcast<u32>(v) & 0x7f800000u) == 0x7f800000u);
}

// std::max(0.f, v) exactly: 0 when v is NaN (C++ returns its first argument
// when the compare is false). WGSL's max() leaves the NaN case unspecified.
fn maxZero(v: f32) -> f32 {
  return select(0.0, v, v > 0.0);
}

// ── expNeg (sweExpNeg in common.h) ───────────────────────────────────────────
// exp(−x) from +, −, ×, floor and ldexp only, in the C++ operation order.
// Always in (0, 1]: x <= 0 is 1, x is clamped to 87.
fn expNeg(x: f32) -> f32 {
  if (!(x > 0.0)) { return 1.0; }
  let xc = min(x, EXP_MAX_ARG);
  let k = floor(xc * EXP_INV_LN2);
  let r = (xc - k * EXP_LN2_HI) - k * EXP_LN2_LO;  // ≈ [0, ln 2)
  // exp(−r), Horner form of the degree-9 Taylor polynomial.
  var p = 1.0 - r * (1.0 / 9.0);
  p = 1.0 - r * (1.0 / 8.0) * p;
  p = 1.0 - r * (1.0 / 7.0) * p;
  p = 1.0 - r * (1.0 / 6.0) * p;
  p = 1.0 - r * (1.0 / 5.0) * p;
  p = 1.0 - r * (1.0 / 4.0) * p;
  p = 1.0 - r * (1.0 / 3.0) * p;
  p = 1.0 - r * (1.0 / 2.0) * p;
  p = 1.0 - r * p;
  return ldexp(p, -i32(k));
}

// ── sub-step clock ───────────────────────────────────────────────────────────
// The time one sub-step integrates (stepOnce's return): min(remaining,
// CFL·dx / max), or all of `remaining` over an all-dry grid. `update` and
// `advance_clock` both call this on the same two values, so the time the
// cells advanced by and the time the clock subtracts are the same float.
fn subStepDt(remaining: f32, maxWaveSpeed: f32) -> f32 {
  if (maxWaveSpeed <= 0.0) { return remaining; }
  return min(remaining, CFL_NUMBER * params.dx / maxWaveSpeed);
}

// ── add_surface ──────────────────────────────────────────────────────────────
@compute @workgroup_size(64)
fn add_surface(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.count) { return; }
  setH(i, hAt(i) + scratch[i]);
}

// ── upstream-edge ghost (upstreamGhost in swe.cpp) ──────────────────────────
// Characteristic inflow for the face above the last row. Inflow speed is
// measured INTO the window (−Z). Built from the interior cell's own depth and
// η, so edgeEta == 0 over a still interior returns that interior exactly.
struct GhostCell { d: f32, qz: f32, qx: f32, };

fn upstreamGhost(dI: f32, hI: f32, qzI: f32, qxI: f32, edgeEta: f32, g: f32) -> GhostCell {
  let wetI = dI > DRY_DEPTH;
  // hI is the raw field η, as in swe.cpp (the ghost reads h, not the purged
  // lift); maxZero keeps std::max's NaN answer.
  let dStill = maxZero(dI - hI);
  let dExt = max(0.0, dStill + edgeEta);
  if (!wetI && dExt <= DRY_DEPTH) { return GhostCell(dI, qzI, qxI); }

  let cExt = sqrt(g * dExt);
  let vExt = 2.0 * (cExt - sqrt(g * dStill));
  let cI = sqrt(g * max(dI, 0.0));
  var vI = 0.0;
  var utI = 0.0;
  if (wetI) { vI = -qzI / dI; utI = qxI / dI; }

  if (vI + cI < 0.0) { return GhostCell(dI, qzI, qxI); }

  var dG: f32;
  var vG: f32;
  if (vExt >= cExt) {
    dG = dExt;
    vG = vExt;
  } else {
    // Interior plus the jump in the incoming invariant (see swe.cpp).
    let dR4 = 0.25 * ((vExt + 2.0 * cExt) - (vI + 2.0 * cI));
    let cG = cI + dR4;
    if (cG <= 0.0) { return GhostCell(0.0, 0.0, 0.0); }
    vG = vI + 2.0 * dR4;
    dG = dI + dR4 * (2.0 * cI + dR4) / g;
  }
  if (dG <= DRY_DEPTH) { return GhostCell(0.0, 0.0, 0.0); }
  return GhostCell(dG, -dG * vG, dG * utI);
}

// ── downstream-edge ghost (downstreamGhost in swe.cpp, ABI 19) ──────────────
// Level boundary below row 0 at the tide stage: the ghost takes the sea's depth
// and the invariant that leaves the window (−Z), w = w_in + 2 (c − c_in), so the
// river's own outflow still runs out while the sea level pushes back.
// downEta == 0 over a still interior returns that interior exactly.
fn downstreamGhost(dI: f32, hI: f32, qzI: f32, qxI: f32, downEta: f32, g: f32) -> GhostCell {
  let wetI = dI > DRY_DEPTH;
  let dStill = maxZero(dI - hI);
  let dExt = max(0.0, dStill + downEta);
  if (!wetI && dExt <= DRY_DEPTH) { return GhostCell(dI, qzI, qxI); }

  let cI = sqrt(g * max(dI, 0.0));
  var wI = 0.0;
  var utI = 0.0;
  if (wetI) { wI = qzI / dI; utI = qxI / dI; }
  if (wI + cI < 0.0) { return GhostCell(dI, qzI, qxI); }
  if (dExt <= DRY_DEPTH) { return GhostCell(0.0, 0.0, 0.0); }

  let cG = sqrt(g * dExt);
  let wG = wI + 2.0 * (cG - cI);
  return GhostCell(dExt, dExt * wG, dExt * utI);
}

fn ghostWaveSpeed(c: GhostCell, g: f32) -> f32 {
  if (c.d <= DRY_DEPTH) { return 0.0; }
  let v = c.qz / c.d;
  let t = c.qx / c.d;
  return sqrt(v * v + t * t) + sqrt(g * c.d);
}

fn isEdgeRow(i: u32) -> bool {
  return params.edgeActive != 0u && i / params.width == params.height - 1u;
}

fn isTideRow(i: u32) -> bool {
  return params.tideActive != 0u && i / params.width == 0u;
}

// ── lift + CFL max ───────────────────────────────────────────────────────────
var<workgroup> wgMax: array<f32, 64>;

@compute @workgroup_size(64)
fn lift(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lid: u32) {
  let i = gid.x;
  // A sub-step past the end of the step (remaining already 0) writes nothing.
  // Not an early return: the barriers below must stay in uniform control flow.
  let stepping = clock.remaining > 0.0;
  var speed = 0.0;
  if (stepping && i < params.count) {
    let n = params.count;
    let depth = max(0.0, (params.H + finiteOrZero(hAt(i))) - bAt(i));
    scratch[i] = depth;
    if (depth > DRY_DEPTH) {
      let ui = finiteOrZero(uAt(i));
      let wi = finiteOrZero(wAt(i));
      scratch[n + i] = depth * ui;
      scratch[2u * n + i] = depth * wi;
      speed = sqrt(ui * ui + wi * wi) + sqrt(params.g * depth);
    } else {
      scratch[n + i] = 0.0;
      scratch[2u * n + i] = 0.0;
    }
    // The inflow ghost enters the CFL max too, so an incoming stage never
    // outruns the step (swe.cpp computes it from the same lifted top row).
    if (isEdgeRow(i)) {
      let ghost = upstreamGhost(depth, hAt(i), scratch[2u * n + i], scratch[n + i], params.edgeEta, params.g);
      speed = max(speed, ghostWaveSpeed(ghost, params.g));
    }
    if (isTideRow(i)) {
      let tide = downstreamGhost(depth, hAt(i), scratch[2u * n + i], scratch[n + i], params.downEta, params.g);
      speed = max(speed, ghostWaveSpeed(tide, params.g));
    }
  }
  wgMax[lid] = speed;
  workgroupBarrier();
  var stride = WORKGROUP / 2u;
  loop {
    if (stride == 0u) { break; }
    if (lid < stride) {
      wgMax[lid] = max(wgMax[lid], wgMax[lid + stride]);
    }
    workgroupBarrier();
    stride = stride / 2u;
  }
  if (stepping && lid == 0u) {
    // Wave speeds are non-negative, so their IEEE bit patterns order like the
    // values: an integer max is a float max.
    atomicMax(&clock.maxSpeedBits, bitcast<u32>(wgMax[0]));
  }
}

// ── HLL + Audusse reconstruction (scalar, as in swe.cpp) ────────────────────
struct Flux { mass: f32, mom: f32, trans: f32, };
struct FaceState { d: f32, qn: f32, qt: f32, };
struct InterfaceFlux { mass: f32, momL: f32, momR: f32, trans: f32, };

fn normalVelocity(s: FaceState) -> f32 {
  if (s.d > DRY_DEPTH) { return s.qn / s.d; }
  return 0.0;
}

fn physicalFlux(s: FaceState, g: f32) -> Flux {
  let un = normalVelocity(s);
  return Flux(s.qn, s.qn * un + 0.5 * g * s.d * s.d, s.qt * un);
}

fn hllFlux(L: FaceState, R: FaceState, g: f32) -> Flux {
  let dryL = L.d <= DRY_DEPTH;
  let dryR = R.d <= DRY_DEPTH;
  if (dryL && dryR) { return Flux(0.0, 0.0, 0.0); }

  let unL = normalVelocity(L);
  let unR = normalVelocity(R);
  let cL = sqrt(g * max(L.d, 0.0));
  let cR = sqrt(g * max(R.d, 0.0));

  var sL: f32;
  var sR: f32;
  if (dryL) {
    sL = unR - 2.0 * cR;
    sR = unR + cR;
  } else if (dryR) {
    sL = unL - cL;
    sR = unL + 2.0 * cL;
  } else {
    sL = min(unL - cL, unR - cR);
    sR = max(unL + cL, unR + cR);
  }

  let FL = physicalFlux(L, g);
  let FR = physicalFlux(R, g);

  if (sL >= 0.0) { return FL; }
  if (sR <= 0.0) { return FR; }

  let inv = 1.0 / (sR - sL);
  return Flux(
    (sR * FL.mass - sL * FR.mass + sL * sR * (R.d - L.d)) * inv,
    (sR * FL.mom - sL * FR.mom + sL * sR * (R.qn - L.qn)) * inv,
    (sR * FL.trans - sL * FR.trans + sL * sR * (R.qt - L.qt)) * inv,
  );
}

fn reconstructedFlux(dL: f32, qnL: f32, qtL: f32, zbL: f32,
                     dR: f32, qnR: f32, qtR: f32, zbR: f32, g: f32) -> InterfaceFlux {
  let surfaceL = dL + zbL;
  let surfaceR = dR + zbR;
  let zbFace = max(zbL, zbR);

  let dLs = max(0.0, surfaceL - zbFace);
  let dRs = max(0.0, surfaceR - zbFace);

  var unL = 0.0; var utL = 0.0; var unR = 0.0; var utR = 0.0;
  if (dL > DRY_DEPTH) { unL = qnL / dL; utL = qtL / dL; }
  if (dR > DRY_DEPTH) { unR = qnR / dR; utR = qtR / dR; }

  let f = hllFlux(FaceState(dLs, dLs * unL, dLs * utL), FaceState(dRs, dRs * unR, dRs * utR), g);

  return InterfaceFlux(
    f.mass,
    f.mom + 0.5 * g * (dL * dL - dLs * dLs),
    f.mom + 0.5 * g * (dR * dR - dRs * dRs),
    f.trans,
  );
}

// x-face flux between cells iL and iR (normal = x, transverse = z).
fn xFace(iL: u32, iR: u32) -> InterfaceFlux {
  return reconstructedFlux(dAt(iL), qxAt(iL), qzAt(iL), bAt(iL), dAt(iR), qxAt(iR), qzAt(iR), bAt(iR), params.g);
}

// z-face flux between cells iL and iR (normal = z, transverse = x).
fn zFace(iL: u32, iR: u32) -> InterfaceFlux {
  return reconstructedFlux(dAt(iL), qzAt(iL), qxAt(iL), bAt(iL), dAt(iR), qzAt(iR), qxAt(iR), bAt(iR), params.g);
}

// ── update ───────────────────────────────────────────────────────────────────
@compute @workgroup_size(64)
fn update(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  // Past the end of the step: leave the field exactly as the last sub-step
  // wrote it (an update at dt 0 would still round-trip u through d·u / d).
  let remaining = clock.remaining;
  if (i >= params.count || !(remaining > 0.0)) { return; }
  let width = params.width;
  let height = params.height;
  let H = params.H;
  let maxWaveSpeed = bitcast<f32>(atomicLoad(&clock.maxSpeedBits));

  // Everything is dry — nothing to advance, but still write back the clamp.
  // Reads the lifted scratch only (d), never the raw field: a non-finite η
  // was purged by the lift. The same holds below, except `b` and the ghost's
  // η, which swe.cpp also reads raw.
  if (maxWaveSpeed <= 0.0) {
    setH(i, dAt(i) + bAt(i) - H);
    setU(i, 0.0);
    setW(i, 0.0);
    return;
  }

  let safeDt = subStepDt(remaining, maxWaveSpeed);
  let dtdx = safeDt / params.dx;

  let x = i % width;
  let z = i / width;
  let row = z * width;

  // Ghost cells mirror the interior (transmissive boundaries).
  let xLeft = select(x - 1u, 0u, x == 0u);
  let xRight = select(x + 1u, width - 1u, x == width - 1u);
  let zDown = select(z - 1u, 0u, z == 0u);
  let zUp = select(z + 1u, height - 1u, z == height - 1u);

  let fxL = xFace(row + xLeft, i);        // this cell is the right side
  let fxR = xFace(i, row + xRight);       // this cell is the left side
  var fzL: InterfaceFlux;
  if (isTideRow(i)) {
    // Downstream face: the tide ghost, over this cell's own bed.
    let tide = downstreamGhost(dAt(i), hAt(i), qzAt(i), qxAt(i), params.downEta, params.g);
    fzL = reconstructedFlux(tide.d, tide.qz, tide.qx, bAt(i), dAt(i), qzAt(i), qxAt(i), bAt(i), params.g);
  } else {
    fzL = zFace(zDown * width + x, i);
  }
  var fzR: InterfaceFlux;
  if (isEdgeRow(i)) {
    // Upstream face: the routed inflow ghost, over this cell's own bed.
    let ghost = upstreamGhost(dAt(i), hAt(i), qzAt(i), qxAt(i), params.edgeEta, params.g);
    fzR = reconstructedFlux(dAt(i), qzAt(i), qxAt(i), bAt(i), ghost.d, ghost.qz, ghost.qx, bAt(i), params.g);
  } else {
    fzR = zFace(i, zUp * width + x);
  }

  var accD = 0.0;
  var accQx = 0.0;
  var accQz = 0.0;
  accD = accD + dtdx * fxL.mass;
  accQx = accQx + dtdx * fxL.momR;
  accQz = accQz + dtdx * fxL.trans;
  accD = accD - dtdx * fxR.mass;
  accQx = accQx - dtdx * fxR.momL;
  accQz = accQz - dtdx * fxR.trans;
  accD = accD + dtdx * fzL.mass;
  accQz = accQz + dtdx * fzL.momR;
  accQx = accQx + dtdx * fzL.trans;
  accD = accD - dtdx * fzR.mass;
  accQz = accQz - dtdx * fzR.momL;
  accQx = accQx - dtdx * fzR.trans;

  let depth = max(0.0, dAt(i) + accD);
  if (depth <= DRY_DEPTH) {
    // Dry: pin the surface to the bed so η reports "no water here". The C++
    // damps after this too, but 0 * damp is still 0.
    setH(i, bAt(i) - H);
    setU(i, 0.0);
    setW(i, 0.0);
    return;
  }
  // exp(−k·dt) (#533): always in (0, 1], and N sub-steps damp like one step
  // of their sum. The linear 1 − k·dt went negative past dt = 1/k.
  let damp = expNeg(safeDt * DAMPING_COEFF);
  setH(i, depth + bAt(i) - H);
  setU(i, ((qxAt(i) + accQx) / depth) * damp);
  setW(i, ((qzAt(i) + accQz) / depth) * damp);
}

// ── advance_clock / settle_clock (one thread) ───────────────────────────────
// After each sub-step's update: subtract the time it integrated (stepOnce's
// return, recomputed from the same remaining and max as `update` used) and
// reset the max for the next sub-step's lift. A no-op past the end of the step.
@compute @workgroup_size(1)
fn advance_clock() {
  let maxWaveSpeed = bitcast<f32>(atomicLoad(&clock.maxSpeedBits));
  atomicStore(&clock.maxSpeedBits, 0u);
  let remaining = clock.remaining;
  if (!(remaining > 0.0)) { return; }
  clock.remaining = remaining - subStepDt(remaining, maxWaveSpeed);
}

// After the last sub-step: whatever the sub-step cap left is this step's
// shortfall. It accumulates in `owed` until the host's next readback copies
// and zeroes it, so a step that lands while a readback is pending is still
// counted exactly once.
@compute @workgroup_size(1)
fn settle_clock() {
  clock.owed = clock.owed + max(clock.remaining, 0.0);
  clock.remaining = 0.0;
}

// ── pack_surface (packSurfaceField, chores.cpp) ─────────────────────────────
// RGBA f32 per cell into scratch[4i .. 4i + 4): (u, w, depth, div), depth =
// max(0, (H + h) − b) with params.H as meanDepth, div = ∂u/∂x + ∂w/∂z by
// central differences, one-sided (half span) on the border, 0 on a dry cell
// or along an axis of extent 1. Same operation order as packCell (div from
// +0, x term then z term). Reads the raw field, as the C++ does.
@compute @workgroup_size(64)
fn pack_surface(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.count) { return; }
  let width = params.width;
  let height = params.height;
  let x = i % width;
  let z = i / width;
  let depth = max(0.0, (params.H + hAt(i)) - bAt(i));
  var div = 0.0;
  if (depth > DRY_DEPTH) {
    let xLo = select(x, x - 1u, x > 0u);
    let xHi = select(x, x + 1u, x < width - 1u);
    let zLo = select(z, z - 1u, z > 0u);
    let zHi = select(z, z + 1u, z < height - 1u);
    let spanX = f32(xHi - xLo) * params.dx;
    let spanZ = f32(zHi - zLo) * params.dx;
    let row = z * width;
    if (spanX > 0.0) { div = div + (uAt(row + xHi) - uAt(row + xLo)) / spanX; }
    if (spanZ > 0.0) { div = div + (wAt(zHi * width + x) - wAt(zLo * width + x)) / spanZ; }
  }
  let o = 4u * i;
  scratch[o] = uAt(i);
  scratch[o + 1u] = wAt(i);
  scratch[o + 2u] = depth;
  scratch[o + 3u] = div;
}

// ── events (applySWEEvent) ───────────────────────────────────────────────────
@compute @workgroup_size(64)
fn apply_events(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= params.count) { return; }
  let width = params.width;
  let i = idx % width;
  let j = idx / width;
  let dx = params.dx;
  let wz = params.originZ + f32(j) * dx;
  let wx = params.originX + f32(i) * dx;
  var still = 1.2;
  if (params.H > 0.0) { still = params.H; }

  // Each event touches only this cell, so looping events per cell in authored
  // order equals applying them one full-grid pass at a time.
  for (var e = 0u; e < min(params.eventCount, MAX_EVENTS); e = e + 1u) {
    let ev = events.items[e];
    let r = max(0.5, ev.radius);
    let r2 = r * r;
    let mag = max(0.0, ev.strength);
    let stepDt = max(0.0, ev.dt);
    let dz = wz - ev.cz;
    // A surge front is a band across the whole window: only its distance in z counts.
    var ddx = wx - ev.cx;
    if (ev.kind == HYDRO_KIND_SURGE) { ddx = 0.0; }
    let d2 = ddx * ddx + dz * dz;
    if (d2 > r2) { continue; }
    let dist = sqrt(d2);
    let wgt = 1.0 - dist / r;
    if (ev.kind == 0) {
      setH(idx, hAt(idx) + mag * stepDt * wgt);
      setW(idx, wAt(idx) - mag * stepDt * wgt * HYDRO_INFLOW_DOWNSTREAM);
    } else if (ev.kind == 1) {
      setH(idx, hAt(idx) - mag * stepDt * wgt * HYDRO_VORTEX_SINK);
      var inv = 0.0;
      if (dist > 1e-4) { inv = 1.0 / dist; }
      setU(idx, uAt(idx) + -dz * inv * mag * stepDt * wgt);
      setW(idx, wAt(idx) + ddx * inv * mag * stepDt * wgt);
    } else if (ev.kind == 2) {
      let shoal = min(mag * wgt, still + 2.0);
      if (shoal > bAt(idx)) { setB(idx, shoal); }
      var side = -1.0;
      if (ddx >= 0.0) { side = 1.0; }
      setU(idx, uAt(idx) + side * mag * stepDt * wgt * HYDRO_BRAID_LATERAL);
    } else if (ev.kind == 3) {
      let damp = max(0.0, 1.0 - mag * stepDt * wgt);
      setU(idx, uAt(idx) * damp);
      setW(idx, wAt(idx) * damp);
    } else if (ev.kind == 4) {
      let stage = min(mag * wgt, still);
      if (hAt(idx) < stage) {
        let k = min(1.0, HYDRO_SURGE_RELAX * stepDt);
        setH(idx, hAt(idx) + (stage - hAt(idx)) * k);
        let carried = -2.0 * (sqrt(HYDRO_SURGE_GRAVITY * (still + stage)) - sqrt(HYDRO_SURGE_GRAVITY * still));
        if (wAt(idx) > carried) { setW(idx, wAt(idx) + (carried - wAt(idx)) * k); }
      }
    }
  }
}

// ── scroll (scrollShallowWater) ──────────────────────────────────────────────
// dst[x, z] = src[x - shiftX, z - shiftZ]: how far the content moves through the
// index frame, (oldOrigin - newOrigin) / dx, so a window travelling downstream
// (-Z) has a positive shiftZ. Cells that leave are dropped, cells that enter take
// the inflow state, and the bed plane extends its nearest edge (a placeholder
// until the rasterizer rewrites it). Pure data movement, so it is bit-exact
// against swe.cpp. Every cell gathers its source into `scratch` — an in-place
// shift would race — and the host copies scratch back over `field`.
@compute @workgroup_size(64)
fn scroll(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.count) { return; }
  let n = params.count;
  let width = i32(params.width);
  let height = i32(params.height);
  // Saturate as the C++ does: past one extent every source is out of range.
  let shiftX = clamp(params.shiftX, -width, width);
  let shiftZ = clamp(params.shiftZ, -height, height);
  let sx = i32(i) % width - shiftX;
  let sz = i32(i) / width - shiftZ;

  var eta = params.inflowEta;
  var uu = params.inflowU;
  var ww = params.inflowW;
  if (sx >= 0 && sx < width && sz >= 0 && sz < height) {
    let s = u32(sz * width + sx);
    eta = hAt(s);
    uu = uAt(s);
    ww = wAt(s);
  }
  let bs = u32(clamp(sz, 0, height - 1) * width + clamp(sx, 0, width - 1));
  scratch[i] = eta;
  scratch[n + i] = uu;
  scratch[2u * n + i] = ww;
  scratch[3u * n + i] = bAt(bs);
}
