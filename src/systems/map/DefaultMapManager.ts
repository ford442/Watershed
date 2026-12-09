import * as THREE from 'three';
import type {
  BaseMapChunk,
  MapConfig,
  MapManager,
  SegmentProgressionConfig,
  SegmentRange,
} from './MapSystem.types';
import {
  buildProceduralSegment,
  DEFAULT_MAP_CONFIG,
  DEFAULT_SEGMENT_PROGRESSION,
} from './MapSystem.generation';

// =============================================================================
// PROCEDURAL FALLBACK MAP MANAGER
// =============================================================================
// Not a placeholder: this is the real procedural generator that both the
// standalone (map-less) treadmill and the authored-map fallback path
// (`fallbackManager` below and in the authored-map manager) fall back to
// once the authored segment sequence runs out. Only the two managers in
// MapSystem.ts construct it (split out of MapSystem.ts).

export class DefaultMapManager implements MapManager {
  chunks: BaseMapChunk[] = [];
  currentChunkIndex = 0;
  private config: MapConfig;
  private nextChunkId = 0;
  private progression: SegmentRange[];

  constructor(config: Partial<MapConfig> = {}, progression: SegmentRange[] = []) {
    this.config = { ...DEFAULT_MAP_CONFIG, ...config };
    this.progression = progression;

    // Generate initial chunks
    for (let i = 0; i < this.config.chunksAhead + 1; i++) {
      this.chunks.push(this.generateChunk(i, this.chunks[this.chunks.length - 1]));
    }
  }

  /**
   * Return the lightweight SegmentProgressionConfig for the given index.
   * Iterates the progression array with "first match wins" semantics, so
   * callers should place more-specific ranges before broader catch-alls.
   */
  getChunkConfig(index: number): SegmentProgressionConfig {
    const base: SegmentProgressionConfig = { ...DEFAULT_SEGMENT_PROGRESSION };
    for (const range of this.progression) {
      const to = range.indexTo ?? Infinity;
      if (index >= range.indexFrom && index <= to) {
        return { ...base, ...range.config };
      }
    }
    return base;
  }

  getChunkAtPosition(position: THREE.Vector3): BaseMapChunk | null {
    // Find chunk whose path contains this position
    return this.chunks.find(chunk => {
      if (!chunk.curve) return false;
      // Simple distance check to chunk center
      const dist = chunk.position.distanceTo(position);
      return dist < chunk.length;
    }) || null;
  }

  generateChunk(index: number, previousChunk?: BaseMapChunk): BaseMapChunk {
    const previousPoints = previousChunk?.pathPoints ?? null;
    const { chunk } = buildProceduralSegment(index, previousPoints, this, {
      seed: this.config.seed + index * 1000,
      ensureContinuity: !!previousChunk,
    });
    chunk.id = `chunk-${this.nextChunkId++}`;
    return chunk;
  }

  update(playerPosition: THREE.Vector3): void {
    // Find current chunk
    const currentChunk = this.getChunkAtPosition(playerPosition);
    if (currentChunk) {
      this.currentChunkIndex = currentChunk.index;
    }

    // Generate ahead if needed
    const maxIndex = Math.max(...this.chunks.map(c => c.index), 0);
    if (maxIndex < this.currentChunkIndex + this.config.chunksAhead) {
      const previousChunk = this.chunks.find(c => c.index === maxIndex);
      this.chunks.push(this.generateChunk(maxIndex + 1, previousChunk));
    }

    // Remove far behind chunks
    this.chunks = this.chunks.filter(chunk =>
      chunk.index >= this.currentChunkIndex - this.config.chunksBehind
    );
  }

  getFlowAtPosition(position: THREE.Vector3): THREE.Vector3 {
    const chunk = this.getChunkAtPosition(position);
    if (!chunk?.curve) return new THREE.Vector3(0, 0, -1);

    // Find closest point on curve
    // Note: getUtoTmapping is expensive, consider caching
    const tangent = chunk.curve.getTangent(0.5); // Simplified
    return tangent;
  }
}
