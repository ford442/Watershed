import { afterEach, describe, expect, it } from 'vitest';
import { Texture } from 'three';
import {
  getWaterFieldSnapshot,
  publishWaterFieldSnapshot,
  queueWaterFieldImpulse,
  waterFieldImpulseQueue,
} from './waterFieldSnapshot';

const live = () => ({ texture: new Texture(), originX: -16, originZ: -40, cellSize: 0.125, size: 256, enabled: true });

describe('waterFieldSnapshot', () => {
  afterEach(() => publishWaterFieldSnapshot(null));

  it('is disabled until a host publishes, and again after it unpublishes', () => {
    expect(getWaterFieldSnapshot().enabled).toBe(false);
    const snapshot = live();
    publishWaterFieldSnapshot(snapshot);
    expect(getWaterFieldSnapshot()).toBe(snapshot);
    publishWaterFieldSnapshot(null);
    expect(getWaterFieldSnapshot().enabled).toBe(false);
    expect(getWaterFieldSnapshot().texture).toBeNull();
  });

  it('drops impulses while no field runs, and clears the queue when the field stops', () => {
    queueWaterFieldImpulse(0, 0, 0.2, -0.01);
    expect(waterFieldImpulseQueue().pending).toBe(0);
    publishWaterFieldSnapshot(live());
    queueWaterFieldImpulse(0, 0, 0.2, -0.01);
    queueWaterFieldImpulse(1, 0, 0.2, -0.01);
    expect(waterFieldImpulseQueue().pending).toBe(2);
    publishWaterFieldSnapshot(null);
    expect(waterFieldImpulseQueue().pending).toBe(0);
  });
});
