import { getTrackBiomeProfile } from '../configs/TrackBiomes';
import { slotDecorInputFor } from '../physics/levelWorld/planInput';
import { LARGE_BOULDER_SCALE, layoutSlotDecor } from './slotDecor';
import { CatmullRomPath } from './meshMath';

const path = new CatmullRomPath([0, 1, 2, 3].map((i) => ({ x: Math.sin(i) * 6, y: -400 - i * 3, z: -900 - i * 30 })));
const profile = getTrackBiomeProfile('slotCanyon');

describe('layoutSlotDecor', () => {
  it('is a function of the path and the segment', () => {
    const a = layoutSlotDecor(path, slotDecorInputFor(7, profile));
    expect(a).toEqual(layoutSlotDecor(path, slotDecorInputFor(7, profile)));
    expect(a).not.toEqual(layoutSlotDecor(path, slotDecorInputFor(8, profile)));
  });

  it('stands on the path, wherever the river has descended to', () => {
    let solid = 0;
    for (let id = 0; id < 20; id += 1) {
      const decor = layoutSlotDecor(path, slotDecorInputFor(id, profile));
      solid += decor.boulders.filter((b) => b.scale > LARGE_BOULDER_SCALE).length;
      for (const { position } of [...decor.boulders, ...decor.wallRocks]) {
        expect(position.y).toBeGreaterThan(-430);
        expect(position.y).toBeLessThan(-370);
      }
    }
    expect(solid).toBeGreaterThan(0);
  });
});
