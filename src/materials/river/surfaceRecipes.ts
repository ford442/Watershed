/**
 * surfaceRecipes.ts — the option sets of the treadmill's segment-relative river
 * surfaces, shared by the scene and the shader warm-up so the two build the same
 * program (a different option set is a different program).
 *
 * Both read the `waterlineHeight` attribute the floor and wall builders write
 * (segmentMeshBuild.ts / segmentMeshWall.ts): the river descends hundreds of
 * metres, so the waterline is a per-vertex height, never a world Y.
 */
import { WALL_WATERLINE_Y } from '../../constants/game';
import { getBiomePalette } from '../../configs/BiomePalettes';
import { WATERLINE_HEIGHT_ATTRIBUTE, type RiverSurfaceOptions } from './createRiverSurfaceMaterial';

/** The canyon floor: the vertex colours already grade it, so wetness and splash moss only. */
export const FLOOR_SURFACE_OPTIONS: Readonly<RiverSurfaceOptions> = Object.freeze({
  enableMoss: false,
  enableTriplanar: false,
  wetnessRange: 1.6,
  heightAttribute: WATERLINE_HEIGHT_ATTRIBUTE,
});

/** The outer wall shell of a non-slot segment, graded and mossed in its biome's colours. */
export function wallSurfaceOptions(biome: string, splashy: boolean): RiverSurfaceOptions {
  const palette = getBiomePalette(biome);
  return {
    enableWetness: true,
    enableMoss: true,
    enableTriplanar: true,
    waterLevel: WALL_WATERLINE_Y,
    wetnessRange: splashy ? 7.5 : 4.0,
    heightAttribute: WATERLINE_HEIGHT_ATTRIBUTE,
    grade: { waterlineTint: palette.wallWaterlineTint, rimColor: palette.wallRimColor },
    mossColor: palette.rockMossColor,
  };
}
