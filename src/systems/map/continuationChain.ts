/**
 * continuationChain.ts — the maps a treadmill runs into after its first one (#668 C).
 *
 * A map's registry `continuation`, then one link per seamless handoff, each starting at a global
 * segment index. A segment resolves to the last map that starts at or before it, so the segments
 * of the map just left keep their own config while the player is still on them.
 */
import type { MapManager, SegmentProgressionConfig } from './MapSystem.types';

export interface WidthBlendStep {
  segmentOffset: number;
  width: number;
  waterWidth: number;
}

export interface ContinuationLink {
  /** The next map's configs, by its own segment index. */
  manager: Pick<MapManager, 'getChunkConfig'>;
  /** The next map's segment that sits at `globalStart`. */
  localStart: number;
  /** Global treadmill index it starts on; null = straight after the first map's authored segments. */
  globalStart: number | null;
  /** Width / water overrides at the seam, by offset from `globalStart`. */
  widthBlend: ReadonlyArray<WidthBlendStep>;
}

export class ContinuationChain {
  private links: ContinuationLink[] = [];

  constructor(initial: ContinuationLink | null = null) {
    if (initial) this.links.push(initial);
  }

  /** Add the next map. A link that would start at or after it is replaced. */
  attach(link: ContinuationLink & { globalStart: number }): void {
    this.links = this.links.filter((other) => other.globalStart !== null && other.globalStart < link.globalStart);
    this.links.push(link);
  }

  /**
   * The config of global segment `index`, or null where no link reaches it. A map already handed
   * off from no longer reports its finish.
   */
  configAt(index: number, primaryTotal: number): SegmentProgressionConfig | null {
    let at = this.links.length - 1;
    while (at >= 0 && (this.links[at]!.globalStart ?? primaryTotal) > index) at -= 1;
    const link = this.links[at];
    if (!link) return null;
    const offset = index - (link.globalStart ?? primaryTotal);
    const cfg = link.manager.getChunkConfig(link.localStart + offset);
    const blend = link.widthBlend.find((step) => step.segmentOffset === offset);
    if (blend) return { ...cfg, width: blend.width, waterWidth: blend.waterWidth, journeyComplete: false };
    const finishes = offset !== 0 && at === this.links.length - 1;
    return { ...cfg, journeyComplete: finishes ? cfg.journeyComplete : false };
  }
}
