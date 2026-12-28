/**
 * handoffChain.campaign.test.ts — one run across the whole campaign (#668 C, #577 remainder).
 *
 * A headless run starts on the glacial source as a seamless journey, and every `journeyComplete`
 * runs the page's `performSeamlessMapHandoff`. The treadmill is walked a segment at a time, the
 * player three segments behind its newest end (as on the page, still on the map being left when
 * the next one attaches), each segment mounted with its colliders and bed, until the delta ends.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMapDefinition, type MapRegistryId } from '../../maps/registry';
import { performSeamlessMapHandoff } from '../../experience/hooks/seamlessMapHandoff';
import { useGameStore } from '../../systems/GameState';
import { HANDOFF_BLEND_SEGMENTS } from '../../systems/journey/journeyContinuity';
import { ProceduralMapManager } from '../../systems/map/MapSystem';
import type { TrackManagerRef } from '../../components/TrackManager';
import { createHeadlessRun, type HeadlessRun } from './createHeadlessRun';
import { stepHeadless } from './stepHeadless';
import { centrelinePilot } from './pilots/centreline';

/** How far behind the newest segment the player is. */
const PLAYER_LAG = 3;
const CHAIN: readonly MapRegistryId[] = ['glacial', 'lumber', 'meander', 'hydro', 'delta'];

/** A map's own config for its segment `index`, as a run that starts on it reads it. */
function ownConfig(mapId: MapRegistryId, index: number) {
  const map = getMapDefinition(mapId);
  return new ProceduralMapManager(map.levelData, map.fallbackProgression, {}, map.continuation ?? null).getChunkConfig(index);
}

const shape = (cfg: ReturnType<typeof ownConfig>) => ({
  biome: cfg.biome,
  type: cfg.type,
  verticalBias: cfg.verticalBias,
  meanderStrength: cfg.meanderStrength,
  forceVehicle: cfg.forceVehicle ?? null,
  safeZone: cfg.safeZone ?? null,
});

let run: HeadlessRun | null = null;
afterEach(() => {
  run?.dispose();
  run = null;
});

describe('seamless journey: glacial → lumber → meander → hydro → delta', () => {
  it('runs on into each map from its first segment, and finishes on the delta', async () => {
    /** Global index of each map's first segment. */
    const startOf = new Map<MapRegistryId, number>([['glacial', 0]]);
    const trackManagerRef = { current: null as TrackManagerRef | null };
    const resetDefaultMapRun = vi.fn();
    const changes: MapRegistryId[] = [];
    const seamlessHandoffRef = { current: false };

    run = await createHeadlessRun({
      mapId: 'glacial',
      launchHour: 18,
      conditions: { temperature: 0, snowpackIndex: 0.3 },
      onSeamlessHandoff: ({ segmentIndex, fromMapId }) => {
        // What the segments still on the treadmill are, before the next map attaches.
        const mapManager = run!.chunk.getMapManager();
        const live = run!.chunk.getActiveSegments().map((s) => s.id).filter((id) => id <= segmentIndex);
        const before = live.map((id) => shape(mapManager.getChunkConfig!(id)));
        const attached = performSeamlessMapHandoff(
          {
            trackManagerRef,
            seamlessHandoffRef,
            resetDefaultMapRun,
            setBiomeContext: () => {},
            setActiveDefaultMapId: () => {},
            onMapChange: (mapId) => {
              changes.push(mapId);
              startOf.set(mapId, segmentIndex + 1);
            },
          },
          fromMapId,
          segmentIndex,
        );
        if (attached) expect(live.map((id) => shape(mapManager.getChunkConfig!(id)))).toEqual(before);
      },
    });
    trackManagerRef.current = run as unknown as TrackManagerRef;

    const pilot = centrelinePilot(run);
    const visited = new Set<number>();
    for (let appends = 0; appends < 200 && !useGameStore.getState().isJourneyComplete; appends += 1) {
      expect(run.chunk.appendForHarness()).toBe(true);
      const newest = run.chunk.getNextSegmentId() - 1;
      // Each segment of each map is the one that map builds on its own, from its first segment
      // on. The seam rows (the handoff's width blend) are its own.
      const [mapId, start] = [...startOf].filter(([, first]) => first <= newest).at(-1)!;
      if (start === 0 || newest - start >= HANDOFF_BLEND_SEGMENTS) {
        const cfg = run.chunk.getMapManager().getChunkConfig!(newest);
        expect(shape(cfg), `${mapId} segment ${newest - start}`).toEqual(shape(ownConfig(mapId, newest - start)));
      }
      const player = newest - PLAYER_LAG;
      run.chunk.synthesizeSegmentEnter(player);
      run.commit();
      const spawn = run.chunk.getSegmentSpawnPoint(player);
      if (spawn && !visited.has(player)) {
        visited.add(player);
        run.body.setTranslation({ x: spawn.x, y: spawn.y + 1.5, z: spawn.z }, true);
        run.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        stepHeadless(run, 2, pilot);
        const at = run.body.translation();
        expect([at.x, at.y, at.z].every(Number.isFinite)).toBe(true);
      }
    }

    expect(changes).toEqual(CHAIN.slice(1));
    expect(run.activeMapId).toBe('delta');
    expect(useGameStore.getState().isJourneyComplete).toBe(true);
    // The harness's own finish too, which is what stops a driven run.
    expect(run.finish).not.toBeNull();
    expect(resetDefaultMapRun).not.toHaveBeenCalled();

    // Glacial ends at 17 and lumber 15 segments after its start; the meander's finish is past its
    // authored segments, in its fallback progression.
    expect(Object.fromEntries(startOf)).toEqual({ glacial: 0, lumber: 18, meander: 34, hydro: 73, delta: 89 });
  });
});
