/**
 * The set-pieces along every map's river, read the way the treadmill reads it
 * (by global index, continuations and hand-offs included).
 */
import '../../maps/levelsSync';
import { getMapDefinition, type MapRegistryId } from '../../maps/registry';
import { attachHandoffContinuation, planMapHandoff } from '../journey/journeyContinuity';
import { ProceduralMapManager } from './MapSystem';
import { segmentGravity, setPieceAt, type SetPieceConfig, type SetPieceSource } from './setPiece';

function mapManager(id: MapRegistryId): ProceduralMapManager {
  const map = getMapDefinition(id);
  return new ProceduralMapManager(map.levelData, map.fallbackProgression, {}, map.continuation ?? null);
}

/** Every run of segments in a set-piece, `first-last kind (shake)`. */
function setPieces(manager: ProceduralMapManager, from: number, to: number): string[] {
  const source: SetPieceSource = { configAt: (index) => manager.getChunkConfig(index) };
  const found: { from: number; to: number; label: string }[] = [];
  for (let index = from; index <= to; index += 1) {
    const { kind, cameraShake } = setPieceAt(source, index);
    if (kind === 'none') continue;
    const label = cameraShake ? `${kind} ${cameraShake}` : kind;
    const last = found.at(-1);
    if (last && last.label === label && last.to === index - 1) last.to = index;
    else found.push({ from: index, to: index, label });
  }
  return found.map((run) => `${run.from === run.to ? run.from : `${run.from}-${run.to}`} ${run.label}`);
}

const fall = (at: number, shake: number) => [`${at - 1} approach ${shake}`, `${at} waterfall ${shake}`, `${at + 1} splash ${shake}`];

describe('set-pieces along each map', () => {
  // Each map's own river, its start to its last authored segment.
  it.each<[MapRegistryId, number, number, string[]]>([
    ['glacial', 0, 17, fall(12, 0.35)],
    ['lumber', 0, 15, [...fall(10, 0.38), '13 rapids']],
    [
      'meander',
      -3,
      30,
      [...fall(14, 0.5), '16-18 pond', '19 rapids', '20-22 slot', '23-27 rapids', ...fall(29, 0.7)],
    ],
    ['hydro', 0, 15, ['3 rapids', '4-5 pond', ...fall(7, 0.4), '11 rapids']],
    ['delta', 0, 21, ['2-8 pond', '14-19 pond']],
    ['first_descent', 0, 6, ['6 pond']],
  ])('%s', (id, from, to, expected) => {
    expect(setPieces(mapManager(id), from, to)).toEqual(expected);
  });

  it('the whole campaign, by global index, each map attached as the one before it finishes', () => {
    const chain = ['glacial', 'lumber', 'meander', 'hydro', 'delta'] as const;
    // Global index of each map's first segment (handoffChain.campaign.test.ts walks to the same).
    const starts = [0, 18, 34, 73, 89];
    const manager = mapManager('glacial');
    for (let i = 1; i < chain.length; i += 1) {
      const plan = planMapHandoff({ fromMapId: chain[i - 1]!, toMapId: chain[i]!, lastSegmentIndex: starts[i]! - 1 });
      attachHandoffContinuation(manager, plan!);
    }
    expect(setPieces(manager, 0, 110)).toEqual([
      ...fall(12, 0.35), // glacial
      ...fall(18 + 10, 0.38), // lumber
      '31 rapids',
      ...fall(34 + 14, 0.5), // meander
      '50-52 pond',
      '53 rapids',
      '54-56 slot',
      '57-61 rapids',
      ...fall(34 + 29, 0.7),
      '76 rapids', // hydro
      '77-78 pond',
      ...fall(73 + 7, 0.4),
      '84 rapids',
      '91-97 pond', // delta
      '103-108 pond',
    ]);
  });
});

/** Every run of segments with gravity other than 1, `first-last multiplier`. */
function heavy(manager: ProceduralMapManager, from: number, to: number): string[] {
  const found: { from: number; to: number; gravity: number }[] = [];
  for (let index = from; index <= to; index += 1) {
    const gravity = segmentGravity(manager.getChunkConfig(index).gravityMultiplier);
    if (gravity === 1) continue;
    const last = found.at(-1);
    if (last && last.gravity === gravity && last.to === index - 1) last.to = index;
    else found.push({ from: index, to: index, gravity });
  }
  return found.map((run) => `${run.from === run.to ? run.from : `${run.from}-${run.to}`} ${run.gravity}`);
}

describe('gravity along each map', () => {
  // Past each map's authored end too: the Meander's procedural 23-29 author their own, and
  // glacial and lumber run on into the next map's fall (global 28 and 30).
  it.each<[MapRegistryId, string[]]>([
    ['glacial', ['12 1.35', '28 1.3']],
    ['lumber', ['10 1.3', '30 1.45']],
    ['meander', ['14 1.45', '23-29 1.2']],
    ['hydro', ['6 1.15', '7 1.35']],
    ['delta', []],
    ['first_descent', []],
  ])('%s', (id, expected) => {
    expect(heavy(mapManager(id), -3, 40)).toEqual(expected);
  });
});

describe('setPieceAt', () => {
  const plain: SetPieceConfig = { type: 'normal', biome: 'canyonSummer', width: 35, rockDensity: 'low' };
  const river = (...configs: Partial<SetPieceConfig>[]): SetPieceSource => ({
    configAt: (index) => ({ ...plain, ...configs[index] }),
  });
  const kinds = (source: SetPieceSource, n: number) => Array.from({ length: n }, (_, i) => setPieceAt(source, i).kind);

  it('gives back-to-back falls both, and a fall on segment 0 no approach behind it', () => {
    expect(kinds(river({ type: 'waterfall' }, { type: 'waterfall' }, {}, { type: 'pond' }), 4)).toEqual([
      'waterfall',
      'waterfall',
      'splash',
      'pond',
    ]);
  });

  it('a narrow slot-biome segment is a slot; a wide one is not', () => {
    const source = river({ biome: 'slotCanyon', width: 20 }, { biome: 'slotCanyon', width: 45 });
    expect(kinds(source, 2)).toEqual(['slot', 'none']);
  });

  it('a fall that authors no shake gets the reference, and the forecast adds to it', () => {
    const source = { ...river({ type: 'waterfall' }), shakeAddAt: () => 0.1 };
    expect(setPieceAt(source, 0).cameraShake).toBeCloseTo(0.6);
    expect(setPieceAt(source, 1).cameraShake).toBeCloseTo(0.6);
    expect(setPieceAt(source, 2).cameraShake).toBe(0);
  });

  it('gravity: what the segment authors, else 1', () => {
    expect(segmentGravity(1.35)).toBe(1.35);
    expect(segmentGravity(undefined)).toBe(1);
  });
});
