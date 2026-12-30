/**
 * walkRiver.ts — a headless run taken down its river a segment at a time, without driving it:
 * for the tables and set-pieces far past where a scripted run gets.
 */
import { vi } from 'vitest';
import { performSeamlessMapHandoff } from '../../experience/hooks/seamlessMapHandoff';
import type { TrackManagerRef } from '../../components/TrackManager';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';
import type { HeadlessRunOptions } from './headlessRunOptions';

/** Builds the river past segment `index` and enters it (entry only moves downstream). */
export function enterSegment(run: HeadlessRun, index: number): void {
  while (run.chunk.getNextSegmentId() <= index + 3) {
    if (!run.chunk.appendForHarness()) throw new Error(`the treadmill would not build past segment ${index}`);
  }
  run.chunk.synthesizeSegmentEnter(index);
}

/** A run that starts on the glacial source and carries on into each next map, as the page's journey does. */
export async function createCampaignRun(options: Omit<HeadlessRunOptions, 'mapId' | 'onSeamlessHandoff'>): Promise<HeadlessRun> {
  const trackManagerRef = { current: null as TrackManagerRef | null };
  const seamlessHandoffRef = { current: false };
  const run = await createHeadlessRun({
    ...options,
    mapId: 'glacial',
    onSeamlessHandoff: ({ segmentIndex, fromMapId }) => {
      performSeamlessMapHandoff(
        {
          trackManagerRef,
          seamlessHandoffRef,
          resetDefaultMapRun: vi.fn(),
          setBiomeContext: () => {},
          setActiveDefaultMapId: () => {},
          onMapChange: () => {},
        },
        fromMapId,
        segmentIndex,
      );
    },
  });
  trackManagerRef.current = run as unknown as TrackManagerRef;
  return run;
}
