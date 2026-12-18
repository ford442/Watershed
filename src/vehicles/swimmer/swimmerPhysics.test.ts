import { describe, expect, it } from 'vitest';
import { SWIM } from '../vehicleMode';
import { addTetherDeltaV, stepSwimMeters, swimColdness, swimDeltaV } from './swimmerPhysics';

const DT = 1 / 60;
const v = () => ({ x: 0, y: 0, z: 0 });

describe('swimmerPhysics (#624 A)', () => {
  it('reads the segment cold as 0 warm … 1 freezing', () => {
    expect(swimColdness(0.8)).toBe(0);
    expect(swimColdness(1)).toBe(0);
    expect(swimColdness(0)).toBe(1);
    expect(swimColdness(0.4)).toBeCloseTo(0.5);
    expect(swimColdness(Number.NaN)).toBe(0);
  });

  it('kicks along the camera\'s stick: up is −z, right is +x, a diagonal no faster', () => {
    const out = v();
    swimDeltaV({ moveX: 0, moveY: 1, stroke: false }, 0, 0, 0, DT, out);
    expect(out.x).toBeCloseTo(0);
    expect(out.z).toBeCloseTo(-SWIM.KICK_ACCEL * DT);
    swimDeltaV({ moveX: 1, moveY: 1, stroke: false }, 0, 0, 0, DT, out);
    expect(Math.hypot(out.x, out.z)).toBeCloseTo(SWIM.KICK_ACCEL * DT);
    expect(out.x).toBeGreaterThan(0);
  });

  it('strokes once per STROKE_PERIOD while held, at the hull when the stick is at rest', () => {
    const out = v();
    let cooldown = swimDeltaV({ moveX: 0, moveY: 0, stroke: true }, 1, 0, 0, DT, out);
    expect(out.x).toBeCloseTo(SWIM.STROKE_DV);
    expect(cooldown).toBe(SWIM.STROKE_PERIOD);
    let strokes = 1;
    for (let t = DT; t < 2; t += DT) {
      cooldown = swimDeltaV({ moveX: 0, moveY: 0, stroke: true }, 1, 0, cooldown, DT, out);
      if (out.x > 0) strokes += 1;
    }
    expect(strokes).toBe(Math.ceil(2 / SWIM.STROKE_PERIOD));
    // Nothing to aim at and no stick: downstream.
    swimDeltaV({ moveX: 0, moveY: 0, stroke: true }, 0, 0, 0, DT, out);
    expect(out.z).toBeCloseTo(-SWIM.STROKE_DV);
  });

  it('the tether pulls only past its free length, capped', () => {
    const out = v();
    addTetherDeltaV(SWIM.TETHER_LENGTH - 0.1, 0, DT, out);
    expect(out.x).toBe(0);
    addTetherDeltaV(SWIM.TETHER_LENGTH + 1, 0, DT, out);
    expect(out.x).toBeCloseTo(Math.min(SWIM.TETHER_MAX_ACCEL, SWIM.TETHER_RATE) * DT);
    const far = v();
    addTetherDeltaV(0, -100, DT, far);
    expect(far.z).toBeCloseTo(-SWIM.TETHER_MAX_ACCEL * DT);
  });

  it('drains breath under the surface and refills above it; out of breath is the swim lost', () => {
    const m = { breath: 1, cold: 0 };
    let lost = false;
    let t = 0;
    while (!lost && t < 60) {
      lost = stepSwimMeters(m, true, 0, false, DT);
      t += DT;
    }
    expect(lost).toBe(true);
    expect(t).toBeCloseTo(SWIM.BREATH_SEC, 0);
    for (let s = 0; s < SWIM.BREATH_REFILL_SEC + 0.1; s += DT) stepSwimMeters(m, false, 0, false, DT);
    expect(m.breath).toBe(1);
  });

  it('cold accrues faster in colder water; hypothermic is the swim lost', () => {
    const warm = { breath: 1, cold: 0 };
    const icy = { breath: 1, cold: 0 };
    for (let s = 0; s < 10; s += DT) {
      stepSwimMeters(warm, false, 0, false, DT);
      stepSwimMeters(icy, false, 1, false, DT);
    }
    expect(warm.cold).toBeCloseTo(10 * SWIM.COLD_BASE_PER_SEC, 2);
    expect(icy.cold).toBeGreaterThan(warm.cold);
    const m = { breath: 1, cold: 1 - 1e-5 };
    expect(stepSwimMeters(m, false, 1, false, DT)).toBe(true);
  });

  it('non-lethal: the meters stop short, and the swim is never lost', () => {
    const m = { breath: 1, cold: 0 };
    for (let s = 0; s < 600; s += DT) expect(stepSwimMeters(m, true, 1, true, DT)).toBe(false);
    expect(m.breath).toBe(SWIM.NON_LETHAL_BREATH_FLOOR);
    expect(m.cold).toBe(SWIM.NON_LETHAL_COLD_CAP);
  });
});
