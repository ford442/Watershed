import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { getMapDefinition } from '../../maps/registry';
import { JSONMapManager } from './MapSystem';
import { buildShelfTrigger } from './shelfTrigger';

const shelfOf = (mapId: 'meander' | 'glacial', index: number) =>
  new JSONMapManager(getMapDefinition(mapId).levelData).getChunkConfig(index).launchShelf!;

/** A fall that leans toward −x, about 100 m of it. */
const fall = new THREE.CatmullRomCurve3(
  [new THREE.Vector3(10, -40, -200), new THREE.Vector3(2, -138, -212)],
);

describe('buildShelfTrigger', () => {
  it("keeps the meander's box where it was tuned", () => {
    const shelf = shelfOf('meander', 14);
    expect(shelf.legacyFrame).toBe(true);
    const trigger = buildShelfTrigger(shelf, fall, 35, 10);
    // 15 m down a fixed fall from the segment start, 13 m left of it, whatever the path does.
    expect(trigger.center.x).toBeCloseTo(-3, 9);
    expect(trigger.center.y).toBeCloseTo(-59.32780842931754, 9);
    expect(trigger.center.z).toBeCloseTo(-202.65145327338925, 9);
    expect(trigger.downstream).toEqual({ x: 0, y: 0, z: -1 });
    expect([trigger.halfWidth, trigger.halfHeight, trigger.halfLength]).toEqual([9, 3, 7]);
  });

  it("follows the segment's own path and length otherwise", () => {
    const shelf = shelfOf('glacial', 12);
    const trigger = buildShelfTrigger(shelf, fall, 26, 7);
    const tangent = fall.getTangent(0.5 + shelf.rockRef.localZ / fall.getLength());
    expect(trigger.zAxis.x).toBeCloseTo(tangent.x, 9);
    expect(trigger.downstream.x).toBeCloseTo(tangent.x / Math.hypot(tangent.x, tangent.z), 9);
    // At the slab: down the path to it, then out along the path's binormal.
    const rockT = 0.5 + shelf.rockRef.localZ / fall.getLength();
    const rock = fall.getPoint(rockT);
    const offset = new THREE.Vector3().copy(trigger.center as THREE.Vector3).sub(rock);
    const lateral = offset.x * trigger.xAxis.x + offset.z * trigger.xAxis.z;
    expect(lateral).toBeCloseTo(shelf.rockRef.localX, 1);
  });
});
