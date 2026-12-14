/**
 * segmentMeshWall — the outer canyon wall shell as plain buffers (#487 Phase B).
 * Split out of segmentMeshBuild.ts as a pure move; the vertex plumbing it shares
 * with the other builders is exported from there.
 */
import { WALL_WATERLINE_Y } from '../constants/game';
import { buildWallShellHeights, TerrainProfile } from './terrainTile';
import { computeVertexNormals, copyRgb, flipTriangleWinding, lerpRgb, planeGrid, rgb, scaleRgb, type Rgb } from './meshMath';
import { clamp, smoothstep } from '../math/scalar';
import {
  rowPathPoints,
  sanitizePositions,
  setTileVertex,
  validLength,
  type GeometryBuffers,
  type GeometryBuildContext,
} from './segmentMeshBuild';

// ---------------------------------------------------------------------------
// Outer wall shell
// ---------------------------------------------------------------------------

/** The outer canyon walls, strata-coloured, with moss / high-water masks and a triplanar-ish uv2. */
export function buildWallShellBuffers(ctx: GeometryBuildContext): GeometryBuffers | null {
  const { segmentPath, segmentId, canyonWidth, biomeProfile, isSlotCanyon, isGlacier } = ctx;
  const len = validLength(ctx, ' for wall');
  if (len === null) return null;

  const shellWidth = isSlotCanyon ? canyonWidth * 0.92 : canyonWidth * 1.5;
  const segmentsX = 24;
  const segmentsZ = Math.max(2, Math.floor(len / 2));
  const shellHeights = buildWallShellHeights({
    pathLength: len,
    shellWidth,
    segmentsX,
    segmentsZ,
    profile: isSlotCanyon ? TerrainProfile.SLOT : TerrainProfile.OPEN,
    wallHeight: biomeProfile.wallHeight,
    segmentId,
  });
  if (!shellHeights) {
    console.warn(`[TrackSegment ${segmentId}] Invalid wall shell (width ${shellWidth})`);
    return null;
  }
  const rowPoints = rowPathPoints(segmentPath, segmentsZ, segmentId);

  const grid = planeGrid(shellWidth, len, segmentsX, segmentsZ);
  const { positions, count } = grid;
  const colors = new Float32Array(count * 3);
  const mossMask = new Float32Array(count);
  const highWaterMask = new Float32Array(count);
  const waterlineHeight = new Float32Array(count);

  const bandPalette = biomeProfile.id === 'cavern'
    ? { waterline: rgb('#101519'), lower: rgb('#262e34'), mid: rgb('#3a444c'), upper: rgb('#4e5860'), rim: rgb('#6a747c') }
    : isSlotCanyon
    ? { waterline: rgb('#2f1a12'), lower: rgb('#7e4123'), mid: rgb('#a95a32'), upper: rgb('#cc8353'), rim: rgb('#d2b08d') }
    : isGlacier
      ? { waterline: rgb('#1a2830'), lower: rgb('#3a5868'), mid: rgb('#607888'), upper: rgb('#8aaabb'), rim: rgb('#d0e8f0') }
      : { waterline: rgb('#24170f'), lower: rgb('#5c3721'), mid: rgb('#87614b'), upper: rgb('#ae9173'), rim: rgb('#c8baa0') };
  const rimGrey = rgb('#9a948b');
  const c: Rgb = { r: 1, g: 1, b: 1 };

  // count × 3 positions, count shell heights, segmentsZ + 1 row points: in range.
  for (let i = 0; i < count; i++) {
    const xLocal = positions[i * 3]!;
    const zLocal = positions[i * 3 + 2]!;

    // Wall height above the path point: terrainTile.ts buildWallShellHeights (#487).
    const localY = shellHeights[i]!;
    const strataWarp =
      Math.sin(zLocal * 0.14 + xLocal * 0.06 + segmentId * 0.17) * (isSlotCanyon ? 1.6 : 1.1) +
      Math.cos(zLocal * 0.22 - xLocal * 0.09) * (isSlotCanyon ? 0.8 : 0.55);

    const relY = localY - WALL_WATERLINE_Y;
    const warpedRelY = relY + strataWarp;

    if (warpedRelY < 0.5) {
      const blend = smoothstep(warpedRelY, -0.5, 0.5);
      lerpRgb(copyRgb(c, bandPalette.waterline), bandPalette.lower, blend);
    } else if (warpedRelY < 4.0) {
      const blend = smoothstep(warpedRelY, 0.5, 4.0);
      lerpRgb(copyRgb(c, bandPalette.lower), bandPalette.mid, blend);
    } else if (warpedRelY < 12.0) {
      const blend = smoothstep(warpedRelY, 4.0, 12.0);
      lerpRgb(copyRgb(c, bandPalette.mid), bandPalette.upper, blend * 0.25);
    } else if (warpedRelY < 18.0) {
      const blend = smoothstep(warpedRelY, 12.0, 18.0);
      lerpRgb(copyRgb(c, bandPalette.mid), bandPalette.upper, blend);
    } else if (warpedRelY < 26.0) {
      const blend = smoothstep(warpedRelY, 18.0, 26.0);
      const rimTint = lerpRgb({ ...bandPalette.rim }, rimGrey, 0.3 + blend * 0.25);
      lerpRgb(copyRgb(c, bandPalette.upper), rimTint, blend);
    } else {
      lerpRgb(copyRgb(c, bandPalette.rim), rimGrey, 0.55);
    }

    const noise1 = Math.sin(zLocal * 0.5 + xLocal * 0.3) * 0.5 + 0.5;
    const noise2 = Math.sin(zLocal * 1.2 + xLocal * 0.8) * 0.5 + 0.5;
    const seedNoise = Math.sin(zLocal * 0.77 + segmentId * 0.31) * 0.5 + 0.5;
    const detailNoise = noise1 * 0.08 + noise2 * 0.04 + seedNoise * 0.05;
    const verticalFade = clamp((warpedRelY + 2.0) / 24.0, 0, 1);
    scaleRgb(c, 0.78 + detailNoise + verticalFade * 0.18);

    const bandNoise = Math.sin(zLocal * 0.3 + xLocal * 0.5) * 0.5 + 0.5;
    const bandNoise2 = Math.cos(zLocal * 0.7 - xLocal * 0.4) * 0.5 + 0.5;
    const normalizedWallHeight = isSlotCanyon ? 22 : 15;
    const heightAboveWater = Math.max(0, Math.min(1, relY / normalizedWallHeight));
    const mossBand = Math.max(0, 1.0 - Math.abs(heightAboveWater - 0.08) / 0.13) * bandNoise;
    const lichenBand = Math.max(0, 1.0 - Math.abs(heightAboveWater - 0.24) / 0.11) * bandNoise2;
    const floodMarkBand =
      Math.max(0, 1.0 - Math.abs(heightAboveWater - 0.38) / 0.06) * (0.7 + bandNoise * 0.3);

    mossMask[i] = Math.max(mossBand, lichenBand * 0.7);
    highWaterMask[i] = floodMarkBand;
    // The wall's waterline convention (relY, as the bands above use it), segment-relative.
    waterlineHeight[i] = relY;

    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;

    setTileVertex(positions, i, rowPoints[Math.floor(i / (segmentsX + 1))]!, xLocal, localY, 10);
  }

  const uv2 = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const wx = positions[i * 3]!;
    const wy = positions[i * 3 + 1]!;
    const wz = positions[i * 3 + 2]!;
    const scale = 0.07;
    const triplanarBlend = Math.abs(wy - WALL_WATERLINE_Y) / 12;
    const u1 = wx * scale;
    const v1 = wz * scale * 0.42;
    const u2 = (wx + wz) * scale * 0.65 + Math.sin(wy * 0.06) * 0.12;
    const v2 = wy * scale * 0.28 + Math.cos((wx - wz) * 0.04) * 0.08;
    const blend = Math.min(1, Math.max(0, triplanarBlend));
    uv2[i * 2] = u1 * (1 - blend) + u2 * blend;
    uv2[i * 2 + 1] = v1 * (1 - blend) + v2 * blend;
  }

  flipTriangleWinding(grid.index);
  if (!sanitizePositions(positions)) computeVertexNormals(positions, grid.index, grid.normals);
  return {
    attributes: {
      position: { array: positions, itemSize: 3 },
      normal: { array: grid.normals, itemSize: 3 },
      uv: { array: grid.uvs, itemSize: 2 },
      color: { array: colors, itemSize: 3 },
      mossMask: { array: mossMask, itemSize: 1 },
      highWaterMask: { array: highWaterMask, itemSize: 1 },
      waterlineHeight: { array: waterlineHeight, itemSize: 1 },
      uv2: { array: uv2, itemSize: 2 },
    },
    index: grid.index,
  };
}

