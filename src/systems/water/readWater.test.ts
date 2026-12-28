import { afterEach, describe, expect, it } from 'vitest';
import { classifyWater, readWaterAt } from './readWater';
import { setSweStageWindow } from './sweStageProbe';

/** A 24 m square of channel flowing down −Z, with a band of slack water behind x < 8. */
function field() {
  const n = 25;
  const make = () => new Float32Array(n * n);
  const [h, u, w, b] = [make(), make(), make(), make()];
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) w[j * n + i] = i < 8 ? -0.05 : -2;
  }
  return { h, u, w, b, width: n, height: n, dx: 1 };
}

describe('reading the water (#659 C.3)', () => {
  afterEach(() => setSweStageWindow(null));

  it('names the tongue, the eddy line and the eddy across a shear', () => {
    setSweStageWindow(field(), 0, 0);
    expect(readWaterAt(15, 12)).toBe('tongue');
    expect(readWaterAt(7.5, 12)).toBe('line');
    expect(readWaterAt(5, 12)).toBeNull();
    expect(readWaterAt(3, 12)).toBeNull();
    expect(readWaterAt(100, 12)).toBeNull();
  });

  it('calls slack water an eddy only beside a current', () => {
    expect(classifyWater(0.1, 0.1, 0.05, 1.2)).toBe('eddy');
    expect(classifyWater(0.3, -0.3, 0.05, 1.2)).toBe('eddy');
    expect(classifyWater(0.1, 0.1, 0.05, 0.3)).toBeNull();
    expect(classifyWater(0.7, 0.7, 0.05, 0.7)).toBeNull();
  });
});
