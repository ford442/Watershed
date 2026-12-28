import { beforeAll, describe, expect, it } from 'vitest';
import { COLLAR_OPEN, COLLAR_TUBE, withFloorCollar } from './floorCollar';
import { loadRapier, type Rapier } from '../rapierModule';

type Point = [number, number];
/** A channel running to −Z from z = `z0`: `ring` swept over three rows 4 m apart. */
function channel(ring: Point[], z0: number) {
  const vertices: number[] = [];
  const indices: number[] = [];
  const n = ring.length;
  for (let row = 0; row < 3; row += 1) for (const [x, y] of ring) vertices.push(x, y, z0 - row * 4);
  for (let row = 0; row < 2; row += 1) {
    for (let c = 0; c + 1 < n; c += 1) {
      const a = row * n + c;
      indices.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
    }
  }
  return withFloorCollar(new Float32Array(vertices), new Uint16Array(indices));
}

const BANK: Point[] = [[-20, 10], [-10, 2], [-4, 0], [4, 0], [10, 2], [20, 10]];
const TUBE: Point[] = [[-1, 6], [-4, 5], [-5, 3], [-3, 0], [3, 0], [5, 3], [4, 5], [1, 6]];

let rapier: Rapier;
beforeAll(async () => {
  rapier = await loadRapier();
});

/** Slide a runner-sized ball down the river from (x, y) and report where it is 3 s later. */
function slide(floors: ReturnType<typeof channel>[], x: number, y: number) {
  const world = new rapier.World({ x: 0, y: -20, z: 0 });
  for (const f of floors) world.createCollider(rapier.ColliderDesc.trimesh(f.vertices, f.indices).setFriction(0));
  const body = world.createRigidBody(rapier.RigidBodyDesc.dynamic().setTranslation(x, y, 9));
  world.createCollider(rapier.ColliderDesc.ball(0.5).setFriction(0), body);
  world.timestep = 1 / 60;
  let lowest = Infinity;
  for (let i = 0; i < 180 && body.translation().z > -2; i += 1) {
    const v = body.linvel();
    body.setLinvel({ x: v.x, y: v.y, z: -8 }, true);
    world.step();
    lowest = Math.min(lowest, body.translation().y);
  }
  const at = { ...body.translation() };
  world.free();
  return { at, lowest };
}

describe('floor collar', () => {
  it('leaves the grid as it is and appends one row, out from the channel and upstream', () => {
    const { vertices, indices } = channel(BANK, 0);
    const count = BANK.length * 3;
    expect(vertices.length / 3).toBe(count + BANK.length);
    expect(indices.length).toBe((BANK.length - 1) * 6 * 3);
    // Under the bed: straight down and back.
    expect(Array.from(vertices.slice((count + 2) * 3, (count + 3) * 3)).map((v) => Math.round(v))).toEqual([-4, -2, COLLAR_OPEN]);
  });

  it('reaches further around a folded tube, up from its roof', () => {
    const { vertices } = channel(TUBE, 0);
    const first = TUBE.length * 3 * 3;
    expect(vertices[first + 1]!).toBeGreaterThan(6 + COLLAR_TUBE * 0.5);
    expect(vertices[first + 2]!).toBeCloseTo(COLLAR_TUBE);
  });

  it('turns a runner on the wide bank into the tube, not past its mouth', () => {
    const floors = [channel(BANK, 12), channel(TUBE, 4)];
    const { at, lowest } = slide(floors, 8, 2.5);
    expect(lowest).toBeGreaterThan(0);
    expect(Math.abs(at.x)).toBeLessThan(5);
    expect(at.z).toBeLessThan(0);
  });

  it('is a ramp up a lip, and nothing at all where the profiles match', () => {
    const lifted = BANK.map(([x, y]): Point => [x, y + 1.5]);
    expect(slide([channel(BANK, 12), channel(lifted, 4)], 0, 0.6).at.y).toBeGreaterThan(1.9);
    const flush = slide([channel(BANK, 12), channel(BANK, 4)], 0, 0.55);
    expect(flush.at.y).toBeLessThan(0.7);
  });
});
