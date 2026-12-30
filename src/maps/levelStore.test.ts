import { describe, expect, it, vi } from 'vitest';

describe('levelStore (#680 D)', () => {
  // A module registry of its own: the suite's setup has already provided the levels to the shared one.
  const freshStore = async () => {
    vi.resetModules();
    return { store: await import('./levelStore'), registry: await import('./registry') };
  };

  it('keeps the menu metadata readable and refuses a level before it has loaded', async () => {
    const { store, registry } = await freshStore();
    expect(store.levelsReady()).toBe(false);
    expect(registry.MAP_REGISTRY.meander.difficulty).toBe('beginner');
    expect(() => registry.MAP_REGISTRY.meander.levelData).toThrow(/before loadLevels/);
  });

  it('serves every level once the chunk is in, and says so', async () => {
    const { store, registry } = await freshStore();
    const told = vi.fn();
    const off = store.subscribeLevels(told);
    await store.loadLevels();
    off();
    expect(told).toHaveBeenCalledTimes(1);
    expect(store.levelsReady()).toBe(true);
    for (const id of registry.mapRegistryIds()) {
      expect(registry.MAP_REGISTRY[id].levelData.segments.length, id).toBeGreaterThan(0);
    }
    expect(registry.MAP_REGISTRY.glacial.continuation?.levelData).toBe(registry.MAP_REGISTRY.lumber.levelData);
  });

  it('a chunk that reads levels resolves only when both are in', async () => {
    const { store } = await freshStore();
    await expect(store.withLevels(Promise.resolve('card'))).resolves.toBe('card');
    expect(store.levelsReady()).toBe(true);
  });
});
