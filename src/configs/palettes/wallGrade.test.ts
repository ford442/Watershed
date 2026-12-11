import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BIOME_IDS, getBiomePalette } from '../BiomePalettes';

const luminance = (hex: string) => {
  const c = new THREE.Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
};

describe('wall grade stops (visual brief B.1)', () => {
  it.each(BIOME_IDS)('%s: a darker waterline tint than its rim colour', (id) => {
    const palette = getBiomePalette(id);
    expect(palette.wallWaterlineTint).toMatch(/^#[0-9a-f]{6}$/i);
    expect(palette.wallRimColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(luminance(palette.wallWaterlineTint)).toBeLessThan(luminance(palette.wallRimColor));
  });
});
