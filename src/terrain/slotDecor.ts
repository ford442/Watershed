/**
 * slotDecor.ts — where a slot canyon's boulders, wall rocks and growth stand.
 *
 * One seeded stream per segment, drawn in a fixed order. The large boulders
 * (scale > `LARGE_BOULDER_SCALE`) are solid, so the physics plan
 * (physics/levelWorld/planBuilder.ts) and `CanyonDecorations`, which draws all
 * of it, read the same list from here. Three-free: it runs on the sim worker.
 */
import { createRng } from '../math/random';
import type { Vec3 } from './meshMath';
import { pathTangent } from './placement/frame';
import type { SegmentPath } from './segmentMeshBuild';

type EulerTuple = [number, number, number];

/** Boulders above this scale are solid obstacles; the rest are scenery. */
export const LARGE_BOULDER_SCALE = 1.5;
/** A boulder is drawn and collided squashed by this much in y. */
export const BOULDER_SQUASH = 0.8;

/** What the layout reads beyond the path (the slot-canyon biome's numbers). */
export interface SlotDecorInput {
  trackWidth: number;
  wallHeight: number;
  wallTightness: number;
  rockDensityBias: number;
  seed: number;
}

export interface SlotBoulder {
  side: number;
  lateralOffset: number;
  alongOffset: number;
  tangent: Vec3;
  right: Vec3;
  centerPoint: Vec3;
  position: Vec3;
  scale: number;
  rotation: EulerTuple;
}

export interface SlotDecor {
  boulders: SlotBoulder[];
  wallRocks: Array<{ position: Vec3; scale: number; rotation: EulerTuple }>;
  vegetation: Array<{ position: Vec3; scale: number; rotation: number }>;
  hangingGrowth: Array<{ position: Vec3; scale: Vec3; rotation: EulerTuple; color: string }>;
}

const SAMPLE_COUNT = 17;

const finite = (v: Vec3): boolean => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

/** `point + right · across + tangent · along`, raised by `up`. */
const offset = (point: Vec3, right: Vec3, across: number, tangent: Vec3, along: number, up: number): Vec3 => ({
  x: point.x + right.x * across + tangent.x * along,
  y: point.y + right.y * across + tangent.y * along + up,
  z: point.z + right.z * across + tangent.z * along,
});

/** The horizontal right of a tangent (utils/segmentSampler `pathLateral`); zero for a vertical one. */
function lateral(tangent: Vec3): Vec3 {
  const length = Math.sqrt(tangent.z * tangent.z + tangent.x * tangent.x) || 1;
  return { x: -tangent.z / length, y: 0, z: tangent.x / length };
}

export function layoutSlotDecor(path: Pick<SegmentPath, 'getPoint'>, input: SlotDecorInput): SlotDecor {
  const { trackWidth, wallHeight, wallTightness, rockDensityBias, seed } = input;
  const out: SlotDecor = { boulders: [], wallRocks: [], vegetation: [], hangingGrowth: [] };
  const rng = createRng(seed);
  const boulderChance = Math.min(0.58, Math.max(0.5, 0.45 + rockDensityBias * 0.07));

  const createBoulder = (side: number, point: Vec3, right: Vec3, tangent: Vec3): SlotBoulder | null => {
    if (rng() > boulderChance) return null;
    const lateralMin = trackWidth * 0.24;
    const lateralMax = trackWidth * 0.45;
    const lateralOffset = lateralMin + rng() * (lateralMax - lateralMin);
    const alongOffset = (rng() - 0.5) * 4.5;
    const position = offset(point, right, side * lateralOffset, tangent, alongOffset, 0.1 + rng() * 1.0);
    return {
      side,
      lateralOffset,
      alongOffset,
      tangent,
      right,
      centerPoint: point,
      position,
      scale: 1.2 + rng() * 1.8, // 1.2 - 3.0
      rotation: [rng() * 0.9, rng() * Math.PI * 2, rng() * 0.8],
    };
  };
  const settle = (b: SlotBoulder): void => {
    b.position = offset(b.centerPoint, b.right, b.side * b.lateralOffset, b.tangent, b.alongOffset, 0.15);
  };

  for (let i = 0; i < SAMPLE_COUNT; i += 1) {
    const t = (i + 0.5) / SAMPLE_COUNT;
    const point = path.getPoint(t);
    if (!finite(point)) continue;
    const tangent = pathTangent(path, t);
    const right = lateral(tangent);
    if (!finite(tangent) || !finite(right)) continue;

    const left = createBoulder(-1, point, right, tangent);
    const rightBoulder = createBoulder(1, point, right, tangent);

    // Deterministic choke-points: a mirrored pair with a narrow, safe gap.
    if (left && rightBoulder) {
      const innerGap = trackWidth - left.lateralOffset - rightBoulder.lateralOffset;
      if (innerGap < 10.0 && rng() > 0.3) {
        const centerGap = 6.0 + left.scale * 0.55 + rightBoulder.scale * 0.55;
        const mirrored = Math.min(trackWidth * 0.42, Math.max(trackWidth * 0.2, centerGap * 0.5));
        for (const b of [left, rightBoulder]) {
          b.lateralOffset = mirrored;
          b.alongOffset *= 0.5;
          settle(b);
        }
      }
    }
    if (left && finite(left.position)) out.boulders.push(left);
    if (rightBoulder && finite(rightBoulder.position)) out.boulders.push(rightBoulder);

    for (let side = -1; side <= 1; side += 2) layoutWall(side, point, right, tangent);
  }

  function layoutWall(side: number, point: Vec3, right: Vec3, tangent: Vec3): void {
    const wallRockCount = 1 + Math.floor(rng() * 2); // 1-2
    for (let j = 0; j < wallRockCount; j += 1) {
      const wallOffset = trackWidth * 0.5 + rng() * 1.2;
      const heightOnWall = rng() * wallHeight * 0.85;
      const position = offset(point, right, side * wallOffset, tangent, (rng() - 0.5) * 5.0, heightOnWall);
      if (!finite(position)) continue;
      out.wallRocks.push({
        position,
        scale: 0.25 + rng() * 0.45,
        rotation: [rng() * Math.PI, rng() * Math.PI * 2, rng() * Math.PI],
      });
    }

    // Wall-clinging mid-height near-miss rocks pushed into the channel by wall tightness.
    if (rng() < 0.65) {
      const channelPush = 0.35 + wallTightness * 1.4 + rng() * 0.4;
      const clingHeight = wallHeight * (0.3 + rng() * 0.4);
      const position = offset(point, right, side * (trackWidth * 0.5 - channelPush), tangent, (rng() - 0.5) * 3.5, clingHeight);
      if (finite(position)) {
        out.wallRocks.push({
          position,
          scale: 0.45 + rng() * 0.65,
          rotation: [rng() * Math.PI * 0.6, rng() * Math.PI * 2, rng() * Math.PI * 0.6],
        });
      }
    }

    // Sparse vegetation high on the walls.
    if (rng() > 0.72) {
      const vegOffset = trackWidth * 0.5 + 0.8 + rng() * 1.2;
      const along = (rng() - 0.5) * 4.0;
      const position = offset(point, right, side * vegOffset, tangent, along, wallHeight * (0.5 + rng() * 0.35));
      if (finite(position)) out.vegetation.push({ position, scale: 0.35 + rng() * 0.6, rotation: rng() * Math.PI * 2 });
    }

    const waterlineBias = rng();
    if (waterlineBias < (side === -1 ? 0.62 : 0.48)) {
      const wallOffset = trackWidth * 0.5 + 0.45 + rng() * 1.35;
      const ledgeHeight = wallHeight * (0.18 + rng() * 0.55);
      const droopLength = 1.2 + rng() * 2.4;
      const position = offset(point, right, side * wallOffset, tangent, (rng() - 0.5) * 3.5, ledgeHeight);
      if (finite(position)) {
        out.hangingGrowth.push({
          position,
          scale: { x: 0.45 + rng() * 0.35, y: droopLength, z: 0.45 + rng() * 0.25 },
          rotation: [0.05 + rng() * 0.12, rng() * Math.PI * 2, side * (0.12 + rng() * 0.18)],
          color: rng() > 0.45 ? '#4b5f32' : '#6b7d46',
        });
      }
    }
  }

  return out;
}
