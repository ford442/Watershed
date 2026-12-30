/**
 * setPieces.campaign.test.ts — every segment's set-piece and the gravity in force in it (#681).
 *
 * Each map is walked a segment at a time, on its own and across the campaign's hand-offs. After
 * each segment is entered, the set-piece on its frame and the run store's multiplier are read.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapRegistryId } from '../../maps/registry';
import { performSeamlessMapHandoff } from '../../experience/hooks/seamlessMapHandoff';
import { useGameStore } from '../../systems/GameState';
import { getSetPiece } from '../../systems/map/segmentFrames';
import type { TrackManagerRef } from '../../components/TrackManager';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';

let run: HeadlessRun | null = null;
afterEach(() => {
  run?.dispose();
  run = null;
});

interface Walked {
  gravity: number[];
  /** `waterfall 0.84` for a fall and its neighbours, else the bare kind. */
  setPieces: string[];
}

const FALL_KINDS = new Set(['approach', 'waterfall', 'splash']);

/** Enters segments `from`…`to` in order, building the river ahead of each. */
function walk(live: HeadlessRun, from: number, to: number): Walked {
  const walked: Walked = { gravity: [], setPieces: [] };
  for (let index = from; index <= to; index += 1) {
    while (live.chunk.getNextSegmentId() <= index + 3) expect(live.chunk.appendForHarness()).toBe(true);
    live.chunk.synthesizeSegmentEnter(index);
    walked.gravity.push(useGameStore.getState().waterfallGravityMultiplier);
    const { kind, intensity } = getSetPiece(index);
    walked.setPieces.push(FALL_KINDS.has(kind) ? `${kind} ${intensity.toFixed(2)}` : kind);
  }
  return walked;
}

/** `[1, 1, 1.45]` from segment 2 → `['2..3: 1', '4: 1.45']`. */
function spans(from: number, values: ReadonlyArray<number | string>): string[] {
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

/** Kinds come from the map's own data: a fall (and its approach and splash) is wherever it is authored. */
const EXPECTED_PIECES: Record<MapRegistryId, string[]> = {
  glacial: ['0..10: none', '11: approach 0.84', '12: waterfall 0.84', '13: splash 0.84', '14..17: none'],
  lumber: [
    '0..8: none', '9: approach 0.87', '10: waterfall 0.87', '11: splash 0.87', '12: none',
    '13: rapids', '14..15: none',
  ],
  meander: [
    '-3..12: none', '13: approach 1.00', '14: waterfall 1.00', '15: splash 1.00', '16..18: pond',
    '19: none', '20..22: slot', '23..27: none', '28: approach 1.18', '29: waterfall 1.18',
    '30: splash 1.18', '31..38: none',
  ],
  hydro: [
    '0..2: none', '3: rapids', '4..5: pond', '6: approach 0.89', '7: waterfall 0.89',
    '8: splash 0.89', '9..10: none', '11: rapids', '12..15: none',
  ],
  delta: ['0..1: none', '2..8: pond', '9..13: none', '14..19: pond', '20..21: none'],
  first_descent: ['0..5: none', '6: pond'],
};

const EXPECTED_CHAIN_PIECES = [
  '0..10: none', '11: approach 0.84', '12: waterfall 0.84', '13: splash 0.84', '14..26: none',
  '27: approach 0.87', '28: waterfall 0.87', '29: splash 0.87', '30: none', '31: rapids',
  '32..46: none', '47: approach 1.00', '48: waterfall 1.00', '49: splash 1.00', '50..52: pond',
  '53: none', '54..56: slot', '57..61: none', '62: approach 1.18', '63: waterfall 1.18',
  '64: splash 1.18', '65..75: none', '76: rapids', '77..78: pond', '79: approach 0.89',
  '80: waterfall 0.89', '81: splash 0.89', '82..83: none', '84: rapids', '85..90: none',
  '91..97: pond', '98..102: none', '103..108: pond', '109..110: none',
];

describe('set-pieces and gravity, segment by segment', () => {
  for (const [mapId, from, to] of MAPS) {
    it(mapId, async () => {
      run = await createHeadlessRun({ mapId, launchHour: 18, conditions: { temperature: 0, snowpackIndex: 0.3 } });
      const walked = walk(run, from, to);
      expect(spans(from, walked.setPieces)).toEqual(EXPECTED_PIECES[mapId]);
      expect(spans(from, walked.gravity)).toEqual(EXPECTED[mapId]);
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
    const walked = walk(run, 0, 110);
    expect(spans(0, walked.setPieces)).toEqual(EXPECTED_CHAIN_PIECES);
    expect(spans(0, walked.gravity)).toEqual(EXPECTED_CHAIN);
    expect(run.activeMapId).toBe('delta');
  });
});
