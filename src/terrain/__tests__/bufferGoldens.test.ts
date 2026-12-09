/**
 * Byte goldens for the segment buffers (#574 D.5).
 *
 * The strict-buffers ratchet (`noUncheckedIndexedAccess`) rewrites index reads
 * in meshMath / erosion with guards and `!`; none of that may move a byte. For
 * the first, eighth and late (index ≥ 20) segment of every map's real walk this
 * pins a SHA-256 of
 *
 *   - meshes: every attribute and index array of the four meshes plus the bed
 *     grid, built on the worker path (spec → structured clone → contextFromSpec,
 *     so the curve is meshMath's CatmullRomPath, not three's);
 *   - placements: the packed placement buffer;
 *   - eroded: those meshes under a fixed erosion plane (erosion.ts +
 *     meshMath.computeVertexNormals).
 *
 * Regenerate deliberately: `GOLDENS_PRINT=1 pnpm exec vitest run bufferGoldens`.
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mapRegistryIds } from '../../maps/registry';
import { erodeSegmentMeshes, erosionPlaneSize } from '../erosion';
import { buildSegmentPlacements } from '../placement';
import { CANYON_VISUAL_SEGMENTS_X, contextFromSpec, segmentMeshSpec, type SegmentMeshBuffers } from '../segmentMeshBuild';
import { buildSegmentMeshBuffers } from '../segmentMeshAssemble';
import { BUFFER_GOLDENS, type BufferDigest } from './bufferGoldenValues';
import { walkMap } from './segmentWalk';

type View = ArrayBufferView | ArrayBuffer;

function digest(views: readonly View[]): BufferDigest {
  const hash = createHash('sha256');
  let length = 0;
  let byteLength = 0;
  for (const v of views) {
    const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    hash.update(bytes);
    length += v instanceof ArrayBuffer ? v.byteLength : (v as unknown as ArrayLike<number>).length;
    byteLength += bytes.byteLength;
  }
  return { hash: hash.digest('hex'), length, byteLength };
}

function meshViews(m: SegmentMeshBuffers): View[] {
  const out: View[] = [];
  for (const mesh of [m.canyon, m.collision, m.wallShell, m.water]) {
    if (!mesh) continue;
    for (const name of Object.keys(mesh.attributes).sort()) out.push(mesh.attributes[name]!.array);
    if (mesh.index) out.push(mesh.index);
  }
  if (m.bed) out.push(m.bed.h, m.bed.rows);
  return out;
}

/** A fixed plane inside ±EROSION_MAX_DEPTH that digs and builds. */
function erosionPlane(size: number): Float32Array {
  const plane = new Float32Array(size);
  for (let i = 0; i < size; i += 1) plane[i] = 0.3 * Math.sin(i * 0.37) * Math.cos(i * 0.011);
  return plane;
}

function computeGoldens(): Record<string, BufferDigest> {
  const out: Record<string, BufferDigest> = {};
  for (const mapId of mapRegistryIds()) {
    const walk = walkMap(mapId);
    for (const { ctx, input, segment } of [walk[0]!, walk[7]!, walk.at(-1)!]) {
      const key = `${mapId}#${segment.id}`;
      const workerCtx = contextFromSpec(structuredClone(segmentMeshSpec(ctx)));
      const meshes = buildSegmentMeshBuffers(workerCtx);
      out[`${key} meshes`] = digest(meshViews(meshes));
      out[`${key} placements`] = digest([buildSegmentPlacements(ctx, input)]);
      if (meshes.bed) {
        const eroded = erodeSegmentMeshes(meshes, erosionPlane(erosionPlaneSize(meshes.bed)), CANYON_VISUAL_SEGMENTS_X);
        out[`${key} eroded`] = digest(meshViews(eroded));
      }
    }
  }
  return out;
}

describe('segment buffer goldens', () => {
  const actual = computeGoldens();
  if (process.env['GOLDENS_PRINT'] === '1') console.log(JSON.stringify(actual, null, 2));

  it('covers every map', () => {
    expect(Object.keys(actual).sort()).toEqual(Object.keys(BUFFER_GOLDENS).sort());
  });

  it.each(Object.keys(BUFFER_GOLDENS))('%s', (key) => {
    expect(actual[key]).toEqual(BUFFER_GOLDENS[key]);
  });
});
