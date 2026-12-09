/**
 * Cached centreline z span per segment curve (split from ChunkManager.ts).
 */
import * as THREE from 'three';
import { indexOfSpanAtZ, type ZSpan } from './segmentFrames';
import type { SegmentData } from './chunkForecastApply';

/**
 * Centreline z span per segment curve. A segment's curve is built once and
 * never mutated (a reused pool slot gets a new curve), so the span is computed
 * on first lookup and the per-frame queries evaluate no curve at all.
 */
// run-state: cache — keyed by the path object; a pure function of it
const zSpans = new WeakMap<THREE.Curve<THREE.Vector3>, ZSpan>();
// run-state: scratch — written before every read, inside one call
const _spanPoint = new THREE.Vector3();

export function zSpanOf(segment: SegmentData): ZSpan {
  let span = zSpans.get(segment.segmentPath);
  if (!span) {
    const zStart = segment.segmentPath.getPoint(0, _spanPoint).z;
    span = { zStart, zEnd: segment.segmentPath.getPoint(1, _spanPoint).z };
    zSpans.set(segment.segmentPath, span);
  }
  return span;
}

/** `indexOfSpanAtZ` over `segments`' cached spans (into `spans`); no curve evaluation, no allocation. */
export function segmentAtZ(
  spans: ZSpan[],
  segments: readonly SegmentData[],
  z: number,
): SegmentData | null {
  spans.length = segments.length;
  for (let i = 0; i < segments.length; i += 1) spans[i] = zSpanOf(segments[i]);
  const index = indexOfSpanAtZ(spans, z);
  return index < 0 ? null : segments[index];
}
