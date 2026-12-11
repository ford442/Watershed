import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '../systems/settings/useSettingsStore';
import { claimRapierWorker, prewarmRaftWorker } from './rapierWorkerSpawn';

/** Every Worker the module constructs, in order. */
let spawned: { url: string; options: WorkerOptions | undefined }[] = [];

beforeEach(() => {
  spawned = [];
  vi.stubGlobal(
    'Worker',
    class FakeWorker {
      constructor(url: URL | string, options?: WorkerOptions) {
        spawned.push({ url: String(url), options });
      }
    },
  );
  useSettingsStore.setState({ physicsWorker: 'auto' });
});

afterEach(() => {
  claimRapierWorker();
  vi.unstubAllGlobals();
  useSettingsStore.setState({ physicsWorker: 'auto' });
});

describe('rapierWorkerSpawn (#623 A.2)', () => {
  it('spawns the worker thread once at prewarm, and hands it to one claim', () => {
    prewarmRaftWorker();
    prewarmRaftWorker();
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.url).toMatch(/rapier\.worker/);
    expect(spawned[0]?.options).toEqual({ type: 'module' });

    const first = claimRapierWorker();
    expect(first).not.toBeNull();
    expect(claimRapierWorker()).toBeNull();

    // Claimed: the next run prewarms a fresh thread.
    prewarmRaftWorker();
    expect(spawned).toHaveLength(2);
  });

  it('spawns nothing when the raft will not use worker physics', () => {
    useSettingsStore.setState({ physicsWorker: 'off' });
    prewarmRaftWorker();
    expect(spawned).toHaveLength(0);
    expect(claimRapierWorker()).toBeNull();
  });

  it('spawns nothing where the browser has no Worker', () => {
    vi.stubGlobal('Worker', undefined);
    prewarmRaftWorker();
    expect(claimRapierWorker()).toBeNull();
  });
});
