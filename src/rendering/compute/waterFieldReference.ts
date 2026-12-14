/**
 * waterFieldReference.ts — the visual water field's step on the CPU (#595 C).
 *
 * `waterField.ts` builds this kernel in TSL; this is the same step in
 * TypeScript, op for op in f32, with half-rounded stores. The parity gate
 * (`waterFieldParity.ts`, `pnpm test:particle-compute`) compares the two
 * texel for texel; the step itself is documented in `waterFieldCore.ts`.
 * Never imported by the game.
 */
import {
  FIELD_CELL_OFFSET,
  FIELD_SPRAY_MAX,
  chopHash,
  f16round,
  waterFieldUniformValues,
  type WaterFieldStepInput,
} from './waterFieldCore';

const f = Math.fround;
const lerp = (a: number, b: number, t: number) => f(a + f(f(b - a) * t));
const smooth = (x: number, lo: number, invRange: number) => {
  const t = Math.min(1, Math.max(0, f(f(x - lo) * invRange)));
  return f(f(t * t) * f(3 - f(2 * t)));
};

/**
 * One step on the CPU, texel for texel what `waterField.ts` builds. `prev` and
 * `next` are size × size × 4 floats (row j = world z); `next` receives
 * half-rounded values, as the GPU's RGBA16F store does. The GPU's sums may
 * fuse into FMAs and its half stores flush denormals, which is what the parity
 * gate's tolerance is for (RENDERER.md, *Visual water field*).
 */
export function stepWaterFieldReference(prev: Float32Array, next: Float32Array, input: WaterFieldStepInput): void {
  const u = waterFieldUniformValues(input);
  const n = u.size;
  const swe = input.swe;
  const sweData = swe?.data ?? null;
  const sweOn = u.sweOn === 1 && sweData !== null;

  const load = (x: number, z: number, c: number) =>
    x >= 0 && x < n && z >= 0 && z < n ? prev[(z * n + x) * 4 + c] : 0;
  const sweLoad = (x: number, z: number, c: number) => (sweData as Float32Array)[(z * u.sweWidth + x) * 4 + c];

  // The Verlet step of texel (x, z): [h', h, foam].
  const wave = (x: number, z: number): [number, number, number] => {
    const h = load(x, z, 0);
    const hp = load(x, z, 1);
    const lap = f(f(f(f(load(x - 1, z, 0) + load(x + 1, z, 0)) + load(x, z - 1, 0)) + load(x, z + 1, 0)) - f(4 * h));
    return [f(f(h + f(f(h - hp) * u.damp)) + f(u.courant2 * lap)), h, load(x, z, 2)];
  };

  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      const o = (j * n + i) * 4;
      const cellX = (u.cellBaseX + i) >>> 0;
      const cellZ = (u.cellBaseZ + j) >>> 0;
      const wx = f((cellX - FIELD_CELL_OFFSET) * u.dx);
      const wz = f((cellZ - FIELD_CELL_OFFSET) * u.dx);

      // 1. Forcing.
      let flowX = u.flowX;
      let flowZ = u.flowZ;
      let depth = u.stillDepth;
      let div = 0;
      if (sweOn) {
        const gx = f(f(wx - u.sweOriginX) * u.sweInvDx);
        const gz = f(f(wz - u.sweOriginZ) * u.sweInvDx);
        if (gx >= 0 && gx <= u.sweMaxX && gz >= 0 && gz <= u.sweMaxZ) {
          const x0 = Math.min(Math.floor(gx), u.sweWidth - 2);
          const z0 = Math.min(Math.floor(gz), u.sweHeight - 2);
          const fx = f(gx - x0);
          const fz = f(gz - z0);
          const at = (c: number) =>
            lerp(
              lerp(sweLoad(x0, z0, c), sweLoad(x0 + 1, z0, c), fx),
              lerp(sweLoad(x0, z0 + 1, c), sweLoad(x0 + 1, z0 + 1, c), fx),
              fz,
            );
          flowX = at(0);
          flowZ = at(1);
          depth = at(2);
          div = at(3);
        }
      }

      // 2. A dry cell is a wall.
      if (!(depth > u.dryDepth)) {
        next[o] = 0;
        next[o + 1] = 0;
        next[o + 2] = 0;
        next[o + 3] = 0;
        continue;
      }

      // 3. Wave, then advection.
      const px = f((i - u.shiftX) - f(flowX * u.dtInvDx));
      const pz = f((j - u.shiftZ) - f(flowZ * u.dtInvDx));
      const x0 = Math.floor(px);
      const z0 = Math.floor(pz);
      const fx = f(px - x0);
      const fz = f(pz - z0);
      const w00 = wave(x0, z0);
      const w10 = wave(x0 + 1, z0);
      const w01 = wave(x0, z0 + 1);
      const w11 = wave(x0 + 1, z0 + 1);
      const blend = (c: number) => lerp(lerp(w00[c], w10[c], fx), lerp(w01[c], w11[c], fx), fz);
      let h = blend(0);
      let hp = blend(1);
      let foam = blend(2);

      const edge = Math.min(Math.min(i, n - 1 - i), Math.min(j, n - 1 - j));
      const sponge = lerp(u.spongeMin, 1, Math.min(f(edge * u.invSponge), 1));
      h = f(h * sponge);
      hp = f(hp * sponge);

      // 4. Chop.
      const speed2 = f(f(flowX * flowX) + f(flowZ * flowZ));
      const turb = f(smooth(speed2, u.chopLo2, u.chopInvRange2) + Math.min(f(Math.abs(div) * u.chopDiv), 1));
      // Bilinear over 4-cell blocks (the kernel's shifts and masks).
      const bx = cellX >>> 2;
      const bz = cellZ >>> 2;
      const tx = f(f((cellX & 3) + 0.5) * 0.25);
      const tz = f(f((cellZ & 3) + 0.5) * 0.25);
      const noise = lerp(
        lerp(chopHash(bx, bz, u.step), chopHash(bx + 1, bz, u.step), tx),
        lerp(chopHash(bx, bz + 1, u.step), chopHash(bx + 1, bz + 1, u.step), tx),
        tz,
      );
      h = f(h + f(f(noise * turb) * u.chopStep));

      // 5. Impulses.
      for (let k = 0; k < u.impulseCount; k += 1) {
        const ddx = f(wx - input.impulses[k * 4]);
        const ddz = f(wz - input.impulses[k * 4 + 1]);
        const q = f(1 - f(f(f(ddx * ddx) + f(ddz * ddz)) * input.impulses[k * 4 + 2]));
        if (q > 0) h = f(h + f(input.impulses[k * 4 + 3] * f(q * q)));
      }

      // 7. Spray potential (the waves' divergence from ∂h/∂t).
      const dhdt = f(f(h - hp) * u.invDt);
      const spray = Math.min(Math.abs(f(div - f(dhdt * u.invWaveDepth))), FIELD_SPRAY_MAX);

      // 6. Foam.
      const gxh = f(f(w10[0] - w00[0]) * u.invDx);
      const gzh = f(f(w01[0] - w00[0]) * u.invDx);
      const slope2 = f(f(gxh * gxh) + f(gzh * gzh));
      const compress = Math.min(u.compressMax, Math.max(u.compressMin, f(1 - f(div * u.dt))));
      foam = f(f(foam * compress) * u.foamDecay);
      const bank = f(1 - smooth(depth, 0, u.invWetBand));
      const jump = smooth(div, u.jumpLo, u.jumpInvRange);
      const cap = smooth(slope2, u.capLo2, u.capInvRange2);
      foam = f(foam + f(f(f(bank * u.foamBankStep) + f(jump * u.foamJumpStep)) + f(cap * u.foamCapStep)));
      foam = Math.min(1, Math.max(0, foam));

      next[o] = f16round(h);
      next[o + 1] = f16round(hp);
      next[o + 2] = f16round(foam);
      next[o + 3] = f16round(spray);
    }
  }
}
