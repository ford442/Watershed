/**
 * gravityTable.campaign.test.ts — the gravity multiplier in force in every segment (#681).
 *
 * Each map is walked a segment at a time, on its own and across the campaign's hand-offs, and
 * the run store's multiplier is read after each segment is entered.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapRegistryId } from '../../maps/registry';
import { performSeamlessMapHandoff } from '../../experience/hooks/seamlessMapHandoff';
import { useGameStore } from '../../systems/GameState';
import type { TrackManagerRef } from '../../components/TrackManager';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';

let run: HeadlessRun | null = null;
afterEach(() => {
  run?.dispose();
  run = null;
});

/** Enters segments `from`…`to` in order, building the river ahead of each, and reads the gravity. */
function walk(live: HeadlessRun, from: number, to: number): number[] {
  const values: number[] = [];
  for (let index = from; index <= to; index += 1) {
    while (live.chunk.getNextSegmentId() <= index + 3) expect(live.chunk.appendForHarness()).toBe(true);
    live.chunk.synthesizeSegmentEnter(index);
    values.push(useGameStore.getState().waterfallGravityMultiplier);
  }
  return values;
}

/** `[1, 1, 1.45]` from segment 2 → `['2..3: 1', '4: 1.45']`. */
function spans(from: number, values: number[]): string[] {
  const out: string[] = [];
  for (let start = 0; start < values.length; ) {
    let end = start;
    while (values[end + 1] === values[start]) end += 1;
    const range = start === end ? `${from + start}` : `${from + start}..${from + end}`;
    out.push(`${range}: ${values[start]}`);
    start = end + 1;
  }
  return out;
}

/** First and last segment of each map walked on its own. */
const MAPS: ReadonlyArray<[MapRegistryId, from: number, to: number]> = [
  ['glacial', 0, 17],
  ['lumber', 0, 15],
  ['meander', -3, 38],
  ['hydro', 0, 15],
  ['delta', 0, 21],
  ['first_descent', 0, 6],
];

const EXPECTED: Record<MapRegistryId, string[]> = {
  // Today's behaviour (#681): an authored value stays in force until something resets it, and
  // segment 14 is 1.45 on every map.
  glacial: ['0..11: 1', '12..13: 1.35', '14: 1.45', '15..17: 1'],
  lumber: ['0..9: 1', '10: 1.3', '11..13: 1', '14: 1.45', '15: 1'],
  meander: ['-3..13: 1', '14: 1.45', '15..22: 1', '23..29: 1.2', '30..38: 1'],
  hydro: ['0..5: 1', '6: 1.15', '7..13: 1.35', '14: 1.45', '15: 1'],
  delta: ['0..13: 1', '14: 1.45', '15..21: 1'],
  first_descent: ['0..6: 1'],
};

/** The delta runs at hydro 7's gravity to the end: no segment after it says otherwise. */
const EXPECTED_CHAIN = [
  '0..11: 1', '12..13: 1.35', '14: 1.45', '15..22: 1', '23..27: 1.2', '28: 1.3',
  '29..47: 1', '48: 1.45', '49..78: 1', '79: 1.15', '80..110: 1.35',
];

describe('gravity multiplier by segment', () => {
  for (const [mapId, from, to] of MAPS) {
    it(mapId, async () => {
      run = await createHeadlessRun({ mapId, launchHour: 18, conditions: { temperature: 0, snowpackIndex: 0.3 } });
      expect(spans(from, walk(run, from, to))).toEqual(EXPECTED[mapId]);
    });
  }

  it('across the campaign: glacial → lumber → meander → hydro → delta, by global segment', async () => {
    const trackManagerRef = { current: null as TrackManagerRef | null };
    const seamlessHandoffRef = { current: false };
    run = await createHeadlessRun({
      mapId: 'glacial',
      launchHour: 18,
      conditions: { temperature: 0, snowpackIndex: 0.3 },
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
    expect(spans(0, walk(run, 0, 110))).toEqual(EXPECTED_CHAIN);
    expect(run.activeMapId).toBe('delta');
  });
});
