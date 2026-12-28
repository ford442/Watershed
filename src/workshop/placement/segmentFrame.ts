/**
 * segmentFrame.ts — a segment of the edited river as a placement frame (River
 * Workshop gizmo placement, #611 / #597 D.3): its path, its terrain tile, and
 * the three conversions every placeable needs.
 *
 *   (s, lateral)  ⇄  world position
 *
 * It is the game's own convention, not a guess: MapSystem builds a segment's
 * path from four points of the level spline, the canyon tile is built around it
 * (`buildCanyonTile`, the visual grid), and placement puts a thing at
 * `path(s) + (lateral, tile.y, 0)` — the tile's lateral is **world X**, its
 * height is **above the row's path point** (never an absolute world Y). So a
 * cross-section is a line of constant Z, and a world point belongs to the row
 * where the path's Z meets its own.
 *
 * The context derivation (canyon / water width, channel profile, tube) is the
 * Workshop's reading of `segmentBuildContext` for an authored segment — close
 * enough to put a gizmo on the surface the player will see; it is not claimed
 * to be bit-for-bit (the treadmill also applies forecast and hand-off blends).
 *
 * Pure: three's curve maths and the tile; no React, no store, no scene.
 */

import * as THREE from 'three';
import { buildChannelProfile } from '../../components/TrackSegment/channelProfile';
import { resolveTubeProfile } from '../../components/TrackSegment/hooks/geometryBuilders';
import { getTrackBiomeProfile, isGlacialBiome } from '../../configs/TrackBiomes';
import { normalizeBiomeId } from '../../configs/biomes';
import { clamp01 } from '../../math/scalar';
import type { LevelData, LevelSegment } from '../../systems/map/MapSystem.types';
import { buildCanyonTile, type GeometryBuildContext } from '../../terrain/segmentMeshBuild';
import type { TerrainTile } from '../../terrain/terrainTile';
import { createTileSample, type TileSample } from '../../terrain/terrainTileSample';
import { sampleTile } from '../../terrain/terrainTileSample';

export type Vec3 = [number, number, number];

/** MapSystem's DEFAULT_MAP_CONFIG.canyonWidth (the module itself is the game's, not the editor's). */
const DEFAULT_CANYON_WIDTH = 35;

export interface SegmentFrame {
  /** `LevelSegment.index` (the level's own base: a campaign map's pre-roll is negative). */
  index: number;
  path: THREE.CatmullRomCurve3;
  pathLength: number;
  canyonWidth: number;
  waterWidth: number;
  /** The floor tile placement samples; null when the segment's numbers are not buildable. */
  readonly tile: TerrainTile | null;
  /** What the segment's meshes are built from (the live preview sends it to its worker). */
  ctx: GeometryBuildContext;
  /** Everything `ctx` was derived from, as text: equal keys build equal meshes. */
  key: string;
}

interface LevelFrames {
  main: THREE.CatmullRomCurve3 | null;
  bySegment: Map<number, SegmentFrame | null>;
}

const levelCache = new WeakMap<LevelData, LevelFrames>();
const tileCache = new Map<string, TerrainTile | null>();
const TILE_CACHE_MAX = 48;

function mainCurve(level: LevelData): THREE.CatmullRomCurve3 | null {
  const raw = level.world?.track?.waypoints ?? [];
  if (raw.length < 2) return null;
  return new THREE.CatmullRomCurve3(
    raw.map((w) => new THREE.Vector3(w[0] ?? 0, w[1] ?? 0, w[2] ?? 0)),
    false,
    'catmullrom',
    0.5,
  );
}

function cachedTile(key: string, ctx: GeometryBuildContext, pathLength: number): TerrainTile | null {
  let tile = tileCache.get(key);
  if (tile === undefined) {
    tile = buildCanyonTile(ctx, pathLength, 'visual');
    if (tileCache.size >= TILE_CACHE_MAX) tileCache.delete(tileCache.keys().next().value as string);
    tileCache.set(key, tile);
  }
  return tile;
}

function buildFrame(level: LevelData, seg: LevelSegment, main: THREE.CatmullRomCurve3): SegmentFrame | null {
  const total = level.world.track.totalSegments || level.segments.length;
  if (!(total > 0)) return null;
  const tStart = seg.index / total;
  const tEnd = (seg.index + 1) / total;
  // MapSystem.generateChunk: four points of the spline, a pond's curve is slack.
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < 4; i += 1) points.push(main.getPoint(clamp01(tStart + (tEnd - tStart) * (i / 3))));
  const path = new THREE.CatmullRomCurve3(points, false, 'catmullrom', seg.type === 'pond' ? 0.1 : 0.5);
  const pathLength = path.getLength();
  if (!(pathLength > 0.5)) return null;

  const biome = normalizeBiomeId(seg.biomeOverride ?? level.world.biome.baseType);
  const profile = getTrackBiomeProfile(biome);
  const isSlot = profile.id === 'slotCanyon';
  const trackWidth = level.world.track.width;
  const canyonWidth = isSlot ? profile.canyonWidth : seg.width || trackWidth || DEFAULT_CANYON_WIDTH;
  const waterWidth = seg.waterWidth ?? (seg.type === 'pond' ? Math.max(45, profile.waterWidth) : profile.waterWidth);
  const isGlacier = isGlacialBiome(biome, profile);
  const ctx: GeometryBuildContext = {
    segmentPath: path,
    segmentId: seg.index,
    canyonWidth,
    waterWidth,
    biome,
    channelProfile: buildChannelProfile({
      segmentId: seg.index,
      pathLength,
      waterWidth,
      segmentType: seg.type ?? 'normal',
      isSlotCanyon: isSlot,
    }),
    isSlotCanyon: isSlot,
    isGlacier,
    biomeProfile: profile,
    tubeProfile: resolveTubeProfile({ isGlacier, biome, ...(seg.type ? { type: seg.type } : {}), canyonWidth }),
    placement: null,
  };

  // Edits to other segments leave this one's tile alone: the key is everything it is built from.
  const pointsKey = points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`).join(';');
  const key = [seg.index, seg.type ?? '', biome, canyonWidth, waterWidth, pathLength.toFixed(3), pointsKey].join('|');
  return {
    index: seg.index,
    path,
    pathLength,
    canyonWidth,
    waterWidth,
    ctx,
    key,
    // Built when placement first samples it: the live preview only wants `ctx`.
    get tile() {
      return cachedTile(key, ctx, pathLength);
    },
  };
}

/** The frame of the segment whose `index` is `index`; null when it does not exist or cannot be built. */
export function segmentFrame(level: LevelData, index: number): SegmentFrame | null {
  let entry = levelCache.get(level);
  if (!entry) {
    entry = { main: mainCurve(level), bySegment: new Map() };
    levelCache.set(level, entry);
  }
  if (entry.bySegment.has(index)) return entry.bySegment.get(index) ?? null;
  const seg = level.segments.find((s) => s.index === index);
  const frame = seg && entry.main ? buildFrame(level, seg, entry.main) : null;
  entry.bySegment.set(index, frame);
  return frame;
}

// ---------------------------------------------------------------------------
// (s, lateral) ⇄ world
// ---------------------------------------------------------------------------

/**
 * The most lateral the floor tile reaches at row `s`, so a gizmo dragged past
 * the canyon rim stays on the surface instead of hovering off it.
 */
export function lateralLimit(frame: SegmentFrame): number {
  return frame.canyonWidth / 2 - 1e-3;
}

const scratch = createTileSample();

/**
 * Tile height at (s, lateral) above the row's path point — the tile's datum.
 * `lateral` is clamped to the tile; null when the tile has nothing there (an
 * unbuildable segment, or the fold of a tube).
 */
export function tileHeight(frame: SegmentFrame, s: number, lateral: number, out: TileSample = scratch): number | null {
  if (!frame.tile) return null;
  const l = Math.max(-lateralLimit(frame), Math.min(lateralLimit(frame), lateral));
  const hit = sampleTile(frame.tile, clamp01(s), l, out);
  return hit.ok ? hit.y : null;
}

/** World position of (s, lateral): the path point, shifted by `lateral` in X, standing on the tile. */
export function worldAt(frame: SegmentFrame, s: number, lateral: number, lift = 0): Vec3 {
  const sc = clamp01(s);
  const l = Math.max(-lateralLimit(frame), Math.min(lateralLimit(frame), lateral));
  const p = frame.path.getPoint(sc);
  const h = tileHeight(frame, sc, l) ?? 0;
  return [p.x + l, p.y + h + lift, p.z];
}

/**
 * The (s, lateral) a world point belongs to: the row is where the path's Z
 * meets the point's (a cross-section is a line of constant Z), the lateral is
 * the X offset from the path there. `s` is clamped to the segment, so a point
 * beyond either end snaps to its end row.
 */
export function locateIn(frame: SegmentFrame, x: number, z: number): { s: number; lateral: number } {
  const STEPS = 48;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i <= STEPS; i += 1) {
    const d = Math.abs(frame.path.getPoint(i / STEPS).z - z);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  // Refine inside the bracket around the best sample (the path is monotone in Z there for any river that runs).
  let lo = Math.max(0, (best - 1) / STEPS);
  let hi = Math.min(1, (best + 1) / STEPS);
  for (let i = 0; i < 24; i += 1) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (Math.abs(frame.path.getPoint(m1).z - z) < Math.abs(frame.path.getPoint(m2).z - z)) hi = m2;
    else lo = m1;
  }
  const s = clamp01((lo + hi) / 2);
  const lateral = x - frame.path.getPoint(s).x;
  return { s, lateral: Math.max(-lateralLimit(frame), Math.min(lateralLimit(frame), lateral)) };
}

/**
 * The segment of the level a world point is nearest, with its (s, lateral).
 * Distance is measured in the plane (X, Z) to the segment's own cross-section
 * point, so a point over a neighbouring segment picks that one.
 */
export function locateInLevel(level: LevelData, x: number, z: number): { frame: SegmentFrame; s: number; lateral: number } | null {
  let best: { frame: SegmentFrame; s: number; lateral: number; d: number } | null = null;
  for (const seg of level.segments) {
    const frame = segmentFrame(level, seg.index);
    if (!frame) continue;
    const at = locateIn(frame, x, z);
    const p = frame.path.getPoint(at.s);
    // A point past the segment's end clamps to it: distance along Z counts, so the next segment wins.
    // The end of one segment is the start of the next: a tie goes to the one it starts (the s term).
    const d = Math.hypot(x - (p.x + at.lateral), z - p.z) + Math.abs(at.lateral) * 0.01 + at.s * 1e-5;
    if (!best || d < best.d) best = { frame, s: at.s, lateral: at.lateral, d };
  }
  return best ? { frame: best.frame, s: best.s, lateral: best.lateral } : null;
}
