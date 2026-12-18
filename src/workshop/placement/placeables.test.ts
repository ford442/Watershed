import { describe, expect, it } from 'vitest';
import { BIOME_IDS } from '../../configs/biomes';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { createTileSample, sampleTile } from '../../terrain/terrainTileSample';
import { createBlankRiver } from '../workshopTemplates';
import {
  PLACEMENT_LIMITS,
  ROTATION_STEP,
  applyPose,
  clampScale,
  listPlaceables,
  localOf,
  readPose,
  snapPosition,
  type PlaceableRef,
} from './placeables';
import { addCheckpoint, addProp, cannotAdd, nudgeInput, removePlaceable } from './placementEdits';
import { locateIn, locateInLevel, segmentFrame, tileHeight, worldAt } from './segmentFrame';

/** A blank river with one authored rock, one hazard and one checkpoint on segment 2. */
function authored(biome = 'canyonSummer'): LevelData {
  const level = createBlankRiver();
  level.world.biome.baseType = biome;
  level.segments[2] = {
    ...level.segments[2]!,
    decorations: { rocks: [{ localX: 3, localZ: 4, scale: 2, rotation: 0.5, rockType: 'slab' }] },
    safeZone: { yMin: -20, yMax: 40, respawnAt: 1 },
  };
  level.hazards = [
    {
      id: 'jam-2',
      kind: 'logJam',
      segmentIndex: 2,
      centerT: 0.4,
      lateralOffset: -2,
      radius: 9,
      trigger: { type: 'proximity', distance: 80 },
    },
  ];
  level.spawns = {
    ...level.spawns,
    checkpoints: [{ segment: 2, position: [0, 0, 0], radius: 6 }],
  };
  const frame = segmentFrame(level, 2)!;
  const at = worldAt(frame, 0.5, 1, 1);
  level.spawns.checkpoints![0]!.position = [at[0], at[1], at[2]];
  return level;
}

const PROP: PlaceableRef = { kind: 'prop', segmentIndex: 2, index: 0 };

/** Where the game puts a thing at (s, lateral): the path point + lateral in X + the tile's height. */
function surfaceY(level: LevelData, segmentIndex: number, s: number, lateral: number): number {
  const frame = segmentFrame(level, segmentIndex)!;
  const out = sampleTile(frame.tile!, s, lateral, createTileSample());
  expect(out.ok).toBe(true);
  return frame.path.getPoint(s).y + out.y;
}

describe('segmentFrame', () => {
  it('worldAt / locateIn round-trip on a blank river', () => {
    const level = createBlankRiver();
    const frame = segmentFrame(level, 1)!;
    expect(frame.tile).not.toBeNull();
    for (const [s, lateral] of [[0.1, -4], [0.5, 0], [0.9, 6]] as const) {
      const w = worldAt(frame, s, lateral);
      const back = locateIn(frame, w[0], w[2]);
      expect(back.s).toBeCloseTo(s, 2);
      expect(back.lateral).toBeCloseTo(lateral, 1);
    }
  });

  it('is cached per level object and null for a segment that does not exist', () => {
    const level = createBlankRiver();
    expect(segmentFrame(level, 0)).toBe(segmentFrame(level, 0));
    expect(segmentFrame(level, 99)).toBeNull();
  });

  it('a point over the next segment is located there', () => {
    const level = createBlankRiver();
    const next = segmentFrame(level, 3)!;
    const w = worldAt(next, 0.5, 2);
    const home = locateInLevel(level, w[0], w[2])!;
    expect(home.frame.index).toBe(3);
  });

  it('keeps the lateral on the tile', () => {
    const frame = segmentFrame(createBlankRiver(), 0)!;
    const far = worldAt(frame, 0.5, 500);
    const onEdge = worldAt(frame, 0.5, frame.canyonWidth);
    expect(far).toEqual(onEdge);
  });
});

describe('readPose / listPlaceables', () => {
  it('lists every kind on the segment, and only that segment\'s', () => {
    const level = authored();
    expect(listPlaceables(level, 2).map((r) => r.kind)).toEqual(['prop', 'hazard', 'checkpoint', 'respawn']);
    expect(listPlaceables(level, 3)).toEqual([]);
    expect(listPlaceables(level, 0).map((r) => r.kind)).toEqual(['spawn']);
  });

  it('reads a prop as a world pose standing on the tile', () => {
    const level = authored();
    const pose = readPose(level, PROP)!;
    const frame = segmentFrame(level, 2)!;
    const s = 0.5 + 4 / frame.pathLength;
    expect(pose.position[1]).toBeCloseTo(surfaceY(level, 2, s, 3), 5);
    expect(pose.scale).toBe(2);
    expect(pose.rotationY).toBe(0.5);
    expect(pose.caps).toEqual({ move: true, rotate: true, scale: true });
  });

  it('is null for a placeable that is gone', () => {
    const level = authored();
    expect(readPose(level, { kind: 'prop', segmentIndex: 2, index: 9 })).toBeNull();
    expect(readPose(level, { kind: 'hazard', id: 'nope' })).toBeNull();
    expect(readPose(level, { kind: 'checkpoint', index: 3 })).toBeNull();
  });
});

describe('applyPose — drag-placing stays on the tile', () => {
  // Acceptance: every biome, a drag to a point off the surface (high above, off to the side) lands on the tile.
  it.each([...BIOME_IDS])('%s: a dragged prop ends on the tile surface', (biome) => {
    const level = authored(biome);
    const frame = segmentFrame(level, 2)!;
    expect(frame.tile).not.toBeNull();
    const target = worldAt(frame, 0.3, -5);
    const next = applyPose(level, PROP, { position: [target[0], target[1] + 40, target[2]] });
    expect(next).not.toBe(level);
    const rock = (next.segments[2]!.decorations!['rocks'] as Array<{ localX: number; localZ: number }>)[0]!;
    const s = 0.5 + rock.localZ / frame.pathLength;
    expect(s).toBeCloseTo(0.3, 1);
    expect(rock.localX).toBeCloseTo(-5, 1);
    const pose = readPose(next, PROP)!;
    expect(pose.position[1]).toBeCloseTo(surfaceY(next, 2, Math.max(0, Math.min(1, s)), rock.localX), 4);
    // The authored fields the drag did not touch ride along.
    const after = (next.segments[2]!.decorations!['rocks'] as unknown as Array<Record<string, unknown>>)[0]!;
    expect(after['rockType']).toBe('slab');
    expect(after['scale']).toBe(2);
  });

  it('does not mutate the level it was given', () => {
    const level = authored();
    const before = JSON.stringify(level);
    applyPose(level, PROP, { position: [5, 0, -80], rotationY: 1, scale: 3 });
    expect(JSON.stringify(level)).toBe(before);
  });

  it('returns the same level when the drag went nowhere', () => {
    const level = authored();
    const pose = readPose(level, PROP)!;
    expect(applyPose(level, PROP, { position: pose.position })).toBe(level);
    expect(applyPose(level, PROP, { rotationY: pose.rotationY })).toBe(level);
    expect(applyPose(level, PROP, { scale: pose.scale })).toBe(level);
  });

  it('snaps rotation to 15° and clamps scale to the schema', () => {
    const level = authored();
    const rotated = applyPose(level, PROP, { rotationY: ROTATION_STEP * 3.4 });
    const rock = (rotated.segments[2]!.decorations!['rocks'] as Array<{ rotation: number }>)[0]!;
    expect(rock.rotation).toBeCloseTo(ROTATION_STEP * 3, 3);
    for (const [kind, value, max, min] of [
      ['prop', 1e3, PLACEMENT_LIMITS.propScale.max, PLACEMENT_LIMITS.propScale.min],
      ['hazard', 1e3, PLACEMENT_LIMITS.hazardRadius.max, PLACEMENT_LIMITS.hazardRadius.min],
      ['checkpoint', 1e3, PLACEMENT_LIMITS.checkpointRadius.max, PLACEMENT_LIMITS.checkpointRadius.min],
    ] as const) {
      expect(clampScale(kind, value)).toBe(max);
      expect(clampScale(kind, -5)).toBe(min);
    }
    const huge = applyPose(level, PROP, { scale: 500 });
    expect((huge.segments[2]!.decorations!['rocks'] as Array<{ scale: number }>)[0]!.scale).toBe(20);
  });

  it('moves a hazard along its segment and keeps its other fields', () => {
    const level = authored();
    const frame = segmentFrame(level, 2)!;
    const to = worldAt(frame, 0.8, 7);
    const next = applyPose(level, { kind: 'hazard', id: 'jam-2' }, { position: to, scale: 12 });
    const h = next.hazards![0]!;
    expect(h.centerT).toBeCloseTo(0.8, 2);
    expect(h.lateralOffset).toBeCloseTo(7, 1);
    expect(h.radius).toBe(12);
    expect(h.trigger).toEqual({ type: 'proximity', distance: 80 });
    expect(h.segmentIndex).toBe(2);
    // A hazard has no heading to turn.
    expect(applyPose(level, { kind: 'hazard', id: 'jam-2' }, { rotationY: 1 })).toBe(level);
  });

  it('keeps a checkpoint at its hover height and moves its segment with it', () => {
    const level = authored();
    const before = readPose(level, { kind: 'checkpoint', index: 0 })!;
    const frame3 = segmentFrame(level, 3)!;
    const to = worldAt(frame3, 0.5, -3);
    const next = applyPose(level, { kind: 'checkpoint', index: 0 }, { position: [to[0], to[1] + 30, to[2]] });
    const c = next.spawns.checkpoints![0]!;
    expect(c.segment).toBe(3);
    expect(c.radius).toBe(6);
    const hoverBefore = before.position[1] - surfaceY(level, 2, 0.5, 1);
    expect(hoverBefore).toBeCloseTo(1, 1);
    expect(c.position[1]! - surfaceY(next, 3, 0.5, -3)).toBeCloseTo(hoverBefore, 1);
  });

  it('turns the spawn by 15° steps in degrees and leaves pitch / roll alone', () => {
    const level = authored();
    const next = applyPose(level, { kind: 'spawn' }, { rotationY: Math.PI / 2 });
    expect(next.spawns.start.rotation).toEqual([0, 90, 0]);
  });

  it('a start upstream of the first row is not pulled onto the path by a nudge, and keeps its offset from the tile', () => {
    const level = authored();
    const before = readPose(level, { kind: 'spawn' })!;
    // The blank river's start is at z = 10 (upstream of the path's first point) and below the tile.
    const frame = segmentFrame(level, 0)!;
    const hover = before.position[1] - (frame.path.getPoint(0).y + (tileHeight(frame, 0, 0) ?? 0));
    const next = applyPose(level, { kind: 'spawn' }, { position: [before.position[0] + 0.5, before.position[1], before.position[2]] });
    const after = readPose(next, { kind: 'spawn' })!;
    expect(after.position[2]).toBeCloseTo(before.position[2], 1);
    expect(after.position[0]).toBeCloseTo(before.position[0] + 0.5, 1);
    expect(after.position[1] - (frame.path.getPoint(0).y + (tileHeight(frame, 0, 0.5) ?? 0))).toBeCloseTo(hover, 0);
  });

  it('dragging a respawn onto another segment retargets respawnAt', () => {
    const level = authored();
    const to = worldAt(segmentFrame(level, 4)!, 0, 0);
    const next = applyPose(level, { kind: 'respawn', segmentIndex: 2 }, { position: to });
    expect(next.segments[2]!.safeZone!.respawnAt).toBe(4);
    expect(next.segments[2]!.safeZone!.yMin).toBe(-20);
  });

  it('snapPosition is the live constraint: on the row, on the tile', () => {
    const level = authored();
    const frame = segmentFrame(level, 2)!;
    const snapped = snapPosition(level, 2, [3, 999, frame.path.getPoint(0.5).z]);
    expect(snapped[1]).toBeCloseTo(surfaceY(level, 2, 0.5, 3 - frame.path.getPoint(0.5).x), 3);
  });
});

describe('nudge', () => {
  it('translate steps along and across the river; coarse steps further', () => {
    const level = authored();
    const pose = readPose(level, PROP)!;
    const fine = nudgeInput(level, pose, 'translate', { x: 1, z: 0, coarse: false })!;
    const coarse = nudgeInput(level, pose, 'translate', { x: 1, z: 0, coarse: true })!;
    expect(fine.position![0] - pose.position[0]).toBeCloseTo(0.5, 1);
    expect(coarse.position![0] - pose.position[0]).toBeCloseTo(5, 1);
    const up = nudgeInput(level, pose, 'translate', { x: 0, z: 1, coarse: false })!;
    expect(up.position![2]).toBeGreaterThan(pose.position[2]);
  });

  it('follows the path: a run of Up presses changes `along`, never `across`', () => {
    // A river that bends (the blank one drifts in X): world-X-fixed nudging would drift the lateral.
    let level = authored();
    const ref = { kind: 'prop', segmentIndex: 2, index: 0 } as const;
    const across0 = localOf(level, readPose(level, ref)!)!.across;
    const along0 = localOf(level, readPose(level, ref)!)!.along;
    for (let i = 0; i < 6; i += 1) {
      const pose = readPose(level, ref)!;
      level = applyPose(level, ref, nudgeInput(level, pose, 'translate', { x: 0, z: 1, coarse: true })!);
    }
    const after = localOf(level, readPose(level, ref)!)!;
    expect(after.across).toBeCloseTo(across0, 1);
    expect(after.along).toBeLessThan(along0);
  });

  it('rotate steps 15° (Shift: 90°) and scale 10 % (Shift: 50 %); a kind that cannot ignores it', () => {
    const level = authored();
    const pose = readPose(level, PROP)!;
    expect(nudgeInput(level, pose, 'rotate', { x: 1, z: 0, coarse: false })!.rotationY).toBeCloseTo(0.5 + ROTATION_STEP);
    expect(nudgeInput(level, pose, 'rotate', { x: -1, z: 0, coarse: true })!.rotationY).toBeCloseTo(0.5 - Math.PI / 2);
    expect(nudgeInput(level, pose, 'scale', { x: 1, z: 0, coarse: false })!.scale).toBeCloseTo(2.2);
    const hazard = readPose(level, { kind: 'hazard', id: 'jam-2' })!;
    expect(nudgeInput(level, hazard, 'rotate', { x: 1, z: 0, coarse: false })).toBeNull();
  });
});

describe('add / remove', () => {
  it('adds a prop over an authored list or none, never over a procedural rock count', () => {
    const level = createBlankRiver();
    expect(cannotAdd(level, 'prop', 0)).toBe('numericRocks'); // blank river: rocks: 5
    expect(addProp(level, 0)).toBeNull();
    const authoredLevel = authored();
    const added = addProp(authoredLevel, 2)!;
    expect((added.level.segments[2]!.decorations!['rocks'] as unknown[]).length).toBe(2);
    expect(added.ref).toEqual({ kind: 'prop', segmentIndex: 2, index: 1 });
    expect(readPose(added.level, added.ref)).not.toBeNull();
    // A segment with no rocks key takes one.
    const bare = authored();
    delete bare.segments[3]!.decorations!['rocks'];
    expect(addProp(bare, 3)).not.toBeNull();
  });

  it('caps at the schema: 30 rocks a segment, 10 checkpoints', () => {
    let level = authored();
    for (let i = 0; i < 40; i += 1) level = addProp(level, 2)?.level ?? level;
    expect((level.segments[2]!.decorations!['rocks'] as unknown[]).length).toBe(PLACEMENT_LIMITS.rocksPerSegment);
    expect(cannotAdd(level, 'prop', 2)).toBe('rocksFull');
    for (let i = 0; i < 20; i += 1) level = addCheckpoint(level, 1)?.level ?? level;
    expect(level.spawns.checkpoints!.length).toBe(PLACEMENT_LIMITS.checkpoints);
    expect(cannotAdd(level, 'checkpoint', 1)).toBe('checkpointsFull');
  });

  it('a new checkpoint sits above the tile of its segment', () => {
    const level = createBlankRiver();
    const added = addCheckpoint(level, 3)!;
    const pose = readPose(added.level, added.ref)!;
    expect(pose.position[1] - surfaceY(added.level, 3, 0.5, 0)).toBeCloseTo(1, 1);
    expect(pose.segmentIndex).toBe(3);
  });

  it('removes what it was asked to and nothing else; the spawn stays', () => {
    const level = authored();
    expect(removePlaceable(level, PROP).segments[2]!.decorations!['rocks']).toBeUndefined();
    expect(removePlaceable(level, { kind: 'hazard', id: 'jam-2' }).hazards).toBeUndefined();
    expect(removePlaceable(level, { kind: 'checkpoint', index: 0 }).spawns.checkpoints).toBeUndefined();
    expect(removePlaceable(level, { kind: 'respawn', segmentIndex: 2 }).segments[2]!.safeZone!.respawnAt).toBeUndefined();
    expect(removePlaceable(level, { kind: 'spawn' })).toBe(level);
  });
});
