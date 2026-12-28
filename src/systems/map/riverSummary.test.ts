import { describe, expect, it } from 'vitest';
import { createBlankRiver } from '../../workshop/workshopTemplates';
import { summarizeRiver } from './riverSummary';

describe('summarizeRiver', () => {
  it('measures the river as it is run, and names its biomes once each, in order', () => {
    const level = createBlankRiver();
    const plain = summarizeRiver(level);
    // Three steps of 30–40 m a segment, whatever the waypoints say.
    expect(plain.lengthM).toBeGreaterThan(5 * 80);
    expect(plain.lengthM).toBeLessThan(5 * 125);
    expect(plain).toMatchObject({ segments: 5, biomes: ['canyonSummer'] });

    level.segments[2]!.biomeOverride = 'slotCanyon';
    level.segments[4]!.biomeOverride = 'summer'; // legacy alias
    expect(summarizeRiver(level).biomes).toEqual(['canyonSummer', 'slotCanyon']);
  });
});
