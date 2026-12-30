/**
 * The treadmill's answers to `setPieceAt`, from the config each segment is built
 * from: the reach manifest's where it has the index, else the map manager's,
 * which resolves a continuation or a handed-off map by global index. Cached, so
 * a per-frame reader allocates nothing, and equal answers are one object, so a
 * React reader re-renders only when the answer changes (not on every append).
 */
import type { NormalizedSegment } from '../reach/ReachNormalizer';
import type { MapManager } from './MapSystem';
import { getForecastEffects, resolveForecastState } from './flowForecast';
import { setPieceAt, type SetPiece, type SetPieceConfig, type SetPieceSource } from './setPiece';

/** What the treadmill builds from, read at lookup time. */
export interface TreadmillConfigs {
  readonly mapManager: MapManager;
  readonly reachSegments: NormalizedSegment[] | null;
  readonly forecastByIndex: Map<number, string>;
}

export class TreadmillSetPieces {
  private readonly found = new Map<number, SetPiece>();
  /** One object per distinct answer: a handful, as maps author a handful of shakes. */
  private readonly answers = new Map<string, SetPiece>();
  private readonly source: SetPieceSource;

  constructor(configs: () => TreadmillConfigs) {
    this.source = {
      configAt: (index): SetPieceConfig => {
        const { reachSegments, mapManager } = configs();
        const reach = reachSegments?.[index];
        // A reach normalises an unauthored shake to 0.
        if (reach) return { ...reach, cameraShake: reach.cameraShake || undefined };
        return mapManager.getChunkConfig(index);
      },
      shakeAddAt: (index) =>
        getForecastEffects(resolveForecastState(configs().forecastByIndex, index)).cameraShakeAdd,
    };
  }

  at(index: number): SetPiece {
    let piece = this.found.get(index);
    if (!piece) {
      const fresh = setPieceAt(this.source, index);
      const key = `${fresh.kind}:${fresh.cameraShake}`;
      piece = this.answers.get(key) ?? fresh;
      this.answers.set(key, piece);
      this.found.set(index, piece);
    }
    return piece;
  }

  /** Whenever what a config resolves to can have changed. */
  clear(): void {
    this.found.clear();
  }
}
