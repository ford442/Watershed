import { TreadmillSetPieces } from './treadmillSetPieces';
import type { TreadmillConfigs } from './treadmillSetPieces';

const config = (type: string, cameraShake?: number) => ({
  type,
  biome: 'canyonSummer',
  width: 35,
  rockDensity: 'low',
  cameraShake,
});

describe('TreadmillSetPieces', () => {
  const configs = {
    mapManager: { getChunkConfig: (i: number) => config(i === 9 ? 'waterfall' : 'normal', 0.3) },
    reachSegments: null as unknown,
    forecastByIndex: new Map<number, string>(),
  };
  const pieces = () => new TreadmillSetPieces(() => configs as unknown as TreadmillConfigs);

  afterEach(() => {
    configs.reachSegments = null;
  });

  it('answers from the map manager: one object while the answer stands, a new one when it changes', () => {
    const lookup = pieces();
    const first = lookup.at(9);
    expect(first.kind).toBe('waterfall');
    expect(lookup.at(9)).toBe(first);
    lookup.clear();
    expect(lookup.at(9)).toBe(first);

    configs.reachSegments = Array.from({ length: 10 }, () => config('pond'));
    expect(lookup.at(9)).toBe(first);
    lookup.clear();
    expect(lookup.at(9).kind).toBe('pond');
  });

  it("answers from the reach manifest where it has the index, its 0 shake meaning unauthored", () => {
    configs.reachSegments = [config('normal', 0), config('waterfall', 0)];
    const lookup = pieces();
    expect(lookup.at(1)).toMatchObject({ kind: 'waterfall', cameraShake: 0.5 });
    expect(lookup.at(2).kind).toBe('splash');
  });
});
