import { buildTreeGeometry, type TreeSpecies } from './TreeAssets';
import { TREE_FOLIAGE_ATTRIBUTE } from '../../materials/foliage/foliageOptions';

/** WebGPU's guaranteed `maxVertexBuffers`: each attribute of a geometry is one buffer. */
const MAX_VERTEX_BUFFERS = 8;
/** What the tree pool's InstancedMesh adds: `instanceMatrix` and `instanceColor`. */
const INSTANCE_BUFFERS = 2;

const SPECIES: TreeSpecies[] = ['conifer', 'broadleaf', 'birch', 'snag'];

describe('buildTreeGeometry', () => {
  it.each(SPECIES)('%s fits WebGPU\'s vertex buffer limit when instanced and tinted', (species) => {
    const names = Object.keys(buildTreeGeometry(species).attributes);
    expect(names.sort()).toEqual(['color', 'normal', 'position', TREE_FOLIAGE_ATTRIBUTE, 'uv'].sort());
    expect(names.length + INSTANCE_BUFFERS).toBeLessThanOrEqual(MAX_VERTEX_BUFFERS);
  });

  it('packs wind, foliage mask, card mask and seed', () => {
    const data = buildTreeGeometry('conifer').getAttribute(TREE_FOLIAGE_ATTRIBUTE);
    const rows = Array.from({ length: data.count }, (_, i) => [data.getX(i), data.getY(i), data.getZ(i), data.getW(i)] as const);
    const trunk = rows.filter(([, foliage]) => foliage === 0);
    const cards = rows.filter(([, , card]) => card === 1);
    expect(trunk.length).toBeGreaterThan(0);
    expect(trunk.every(([, , card, seed]) => card === 0 && seed === 0)).toBe(true);
    // Ten needle cards of two triangles, each with its own seed.
    expect(cards).toHaveLength(60);
    expect(cards.every(([, foliage]) => foliage === 1)).toBe(true);
    expect(new Set(cards.map(([, , , seed]) => seed)).size).toBe(10);
    expect(rows.every(([wind]) => wind > 0)).toBe(true);
  });
});
