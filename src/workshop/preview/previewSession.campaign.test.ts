/**
 * The live preview on the shipped WASM, in Node (#658 B): a real sim-worker core behind a worker
 * that clones every message and answers only when pumped. An edit rebuilds the segments it
 * touched and moves the flood line, a dam release and a flash flood raise it, and the page's own
 * run does not change by a byte.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SimWorkerProxy } from '../../sim/createSimWorkerProxy';
import { createSimWorkerCore } from '../../sim/simWorkerCore';
import type { SimWorkerCommand, SimWorkerLike, SimWorkerResponse } from '../../sim/simWorkerProtocol';
import { loadHeadlessNative } from '../../sim/headless/nativeNode';
import { activeRun, freshRun, liveRunCount } from '../../sim/core/runScope';
import { runDigest } from '../../sim/core/runDigest';
import { createHazardStepper } from '../../systems/hazards/hazardRuntime';
import { initRunSession } from '../../systems/journey/runSession';
import { useGameStore } from '../../systems/GameState';
import type { LevelData } from '../../systems/map/MapSystem.types';
import type { WatershedNativeModule } from '../../systems/water/wasmAbi';
import { createBlankRiver } from '../workshopTemplates';
import { PreviewSession } from './previewSession';

let native: WatershedNativeModule;
beforeAll(async () => {
  native = await loadHeadlessNative();
});

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function open(level: LevelData) {
  const sent: SimWorkerCommand[] = [];
  const queue: SimWorkerCommand[] = [];
  const answers: SimWorkerResponse[] = [];
  const listeners = new Set<(event: MessageEvent<SimWorkerResponse>) => void>();
  const core = createSimWorkerCore(native, (response, transfer = []) => {
    answers.push(structuredClone(response, { transfer }));
  });
  const proxy = new SimWorkerProxy({
    postMessage(message: SimWorkerCommand, transfer: Transferable[] = []) {
      const clone = structuredClone(message, { transfer });
      sent.push(clone);
      queue.push(clone);
    },
    addEventListener(type: string, listener: never) {
      if (type === 'message') listeners.add(listener);
    },
    removeEventListener(type: string, listener: never) {
      if (type === 'message') listeners.delete(listener);
    },
  } as unknown as SimWorkerLike);
  const pump = async () => {
    while (queue.length || answers.length) {
      for (const command of queue.splice(0)) core.handle(command);
      for (const response of answers.splice(0)) for (const l of listeners) l({ data: response } as MessageEvent<SimWorkerResponse>);
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  const session = new PreviewSession(proxy, createHazardStepper);
  cleanups.push(() => {
    session.dispose();
    core.dispose();
  });
  session.setFocus(2);
  session.setLevel(level);
  const run = async (seconds: number, speed = 1) => {
    for (let i = 0; i < Math.round((seconds * 60) / Math.max(1, speed)); i += 1) {
      await pump();
      session.frame(1 / 60, speed);
    }
    await pump();
    session.frame(0, speed);
  };
  const tilesBuilt = () => sent.flatMap((c) => (c.type === 'BUILD_TILE' ? [c.spec.segmentId] : []));
  return { session, run, sent, tilesBuilt };
}

const widen = (level: LevelData, index: number, waterWidth: number): LevelData => ({
  ...level,
  segments: level.segments.map((s) => (s.index === index ? { ...s, waterWidth } : s)),
});

const withHazard = (level: LevelData, kind: 'damRelease' | 'flashFlood'): LevelData => ({
  ...level,
  hazards: [
    {
      id: `h-${kind}`,
      kind,
      segmentIndex: 2,
      // An hour the run is not at: the trigger button does not wait for it.
      hours: [3],
      trigger: { type: 'proximity', distance: 20 },
      telegraphSeconds: 1.5,
      activeSeconds: 12,
      release: { discharge: 160, rampSeconds: 1, stage: 0.8 },
    },
  ],
} as LevelData);

describe('the Workshop live preview', () => {
  it('puts water in the river, and a width edit moves the flood line, rebuilding only its segment', async () => {
    const level = createBlankRiver();
    const { session, run, tilesBuilt } = open(level);
    await run(2);
    expect(session.riverRevision).toBe(1);
    // The window round segment 2: the segments it reaches, at their played lengths.
    expect(tilesBuilt().sort()).toEqual([1, 2, 3]);
    const before = session.widths();
    expect(before.now).toBeGreaterThan(2);
    expect(before.peak).toBeGreaterThanOrEqual(before.now);

    session.setLevel(widen(level, 2, 6));
    await run(0.5);
    expect(tilesBuilt().slice(3)).toEqual([2]);
    expect(session.riverRevision).toBe(2);
    const narrow = session.widths();
    session.setLevel(widen(level, 2, 26));
    await run(0.5);
    const wide = session.widths();
    expect(wide.peak).toBeGreaterThan(narrow.peak + 3);
  });

  it('a paused preview still settles on an edit, then stands still', async () => {
    const level = createBlankRiver();
    const { session, run } = open(level);
    await run(1);
    session.setLevel(widen(level, 2, 26));
    await run(1, 0);
    expect(session.riverRevision).toBe(2);
    const clock = session.clock;
    await run(1, 0);
    expect(session.clock).toBe(clock);
  });

  it('edits that change no geometry leave the water running', async () => {
    const level = createBlankRiver();
    const { session, run, tilesBuilt } = open(level);
    await run(1);
    session.setLevel({ ...level, metadata: { ...level.metadata, name: 'Renamed' } });
    await run(0.5);
    expect(session.riverRevision).toBe(1);
    expect(tilesBuilt()).toHaveLength(3);
  });

  it.each(['damRelease', 'flashFlood'] as const)('%s raises the flood line from its button, again and again', async (kind) => {
    const { session, run } = open(withHazard(createBlankRiver(), kind));
    await run(3);
    const calm = session.widths().peak;
    for (let round = 0; round < 2; round += 1) {
      session.trigger(`h-${kind}`);
      await run(0.5, 4);
      expect(session.liveHazard()?.phase).toBe('telegraph');
      await run(12, 4);
      expect(session.widths().peak).toBeGreaterThan(calm + 0.5);
    }
  });

  it("leaves the page's run byte-identical, and nothing behind when it closes", async () => {
    freshRun('page');
    initRunSession({ mapId: 'meander' });
    useGameStore.getState().setCurrentSegmentIndex(3);
    const page = runDigest(activeRun());
    const runs = liveRunCount();

    const level = withHazard(createBlankRiver(), 'damRelease');
    const { session, run } = open(level);
    await run(1);
    session.setLevel(widen(level, 2, 20));
    session.trigger('h-damRelease');
    await run(4, 4);
    expect(runDigest(activeRun())).toEqual(page);
    session.dispose();
    expect(runDigest(activeRun())).toEqual(page);
    expect(liveRunCount()).toBe(runs);
  });
});
