/**
 * seamlessMapHandoff.ts — the campaign's in-place map handoff (no TrackManager
 * remount), split from useExperienceWorld. The hook binds its React state in `args`.
 */
import type { RefObject } from 'react';
import type { BiomeId } from '../../configs/biomes';
import type { TrackManagerRef } from '../../components/TrackManager';
import { useGameStore } from '../../systems/GameState';
import { commitTimedFinish } from '../../systems/ghost/runFinish';
import { getRecordedSplits } from '../../systems/ghost/SplitRecorder';
import { queueFinishStones } from '../../systems/journey/finishStones';
import { getActiveRunKey } from '../../utils/runContext';
import type { MapRegistryId } from '../../maps/registry';
import { getJourneyCompletionDecision, syncMapUrl } from '../../maps/campaign';
import { advanceRunSessionMap, saveJourneyCheckpoint } from '../../systems/journey/runSession';
import { kickoffMapHandoff } from '../../systems/journey/journeyHandoff';
import { planMapHandoff } from '../../systems/journey/journeyContinuity';

export interface SeamlessHandoffArgs {
  trackManagerRef: RefObject<TrackManagerRef | null>;
  seamlessHandoffRef: { current: boolean };
  resetDefaultMapRun: (targetMapId: MapRegistryId) => void;
  setBiomeContext: (biomeId: BiomeId, durationOverride?: number) => void;
  setActiveDefaultMapId: (mapId: MapRegistryId) => void;
  onMapChange?: ((mapId: MapRegistryId) => void) | undefined;
}

export function performSeamlessMapHandoff(
  { trackManagerRef, seamlessHandoffRef, resetDefaultMapRun, setBiomeContext, setActiveDefaultMapId, onMapChange }: SeamlessHandoffArgs,
  fromMapId: MapRegistryId,
  segmentIndex: number,
): boolean {
  const decision = getJourneyCompletionDecision(fromMapId);
  if (decision.kind !== 'continue') {
    // Final map — fall through to classic journey-complete overlay.
    if (!useGameStore.getState().isJourneyComplete) {
      // Commit the timed PB synchronously, before the Zustand flip below —
      // any component reading isJourneyComplete=true must see the final
      // getRunBest() already, not a stale pre-commit value.
      commitTimedFinish(getActiveRunKey(fromMapId), fromMapId);
      useGameStore.getState().setJourneyComplete();
    }
    return false;
  }

  const nextMapId = decision.nextMapId;
  const plan =
    planMapHandoff({
      fromMapId,
      toMapId: nextMapId,
      lastSegmentIndex: segmentIndex,
    }) ?? null;

  if (!plan) return false;

  const kickoff = kickoffMapHandoff({
    fromMapId,
    toMapId: nextMapId,
    segmentIndex,
  });
  if (!kickoff) return false;

  const attached = trackManagerRef.current?.handoffToMap?.({
    nextMapId,
    plan: kickoff.plan,
  });
  if (!attached) {
    console.warn(
      `[useExperienceWorld] Seamless handoff attach failed for ${fromMapId} → ${nextMapId}; falling back to remount`,
    );
    resetDefaultMapRun(nextMapId);
    return false;
  }

  seamlessHandoffRef.current = true;
  // The map just left was finished: its stones bank now; the journey's last map banks at its commit.
  queueFinishStones(fromMapId, getRecordedSplits());

  const score = useGameStore.getState().score;
  advanceRunSessionMap(nextMapId, { score, segmentIndex: plan.nextMapStartIndex });
  saveJourneyCheckpoint({
    mapId: nextMapId,
    segmentIndex: plan.nextMapStartIndex,
    score,
  });

  // Cross-fade biome (no snap); keep Canvas + vehicle motion.
  setBiomeContext(kickoff.biomeKickoff.biomeId, kickoff.biomeKickoff.durationSeconds);
  useGameStore.getState().clearJourneyComplete();
  useGameStore.setState({
    currentBiome: kickoff.biomeKickoff.biomeId,
    isPaused: false,
  });

  setActiveDefaultMapId(nextMapId);
  syncMapUrl(nextMapId);
  onMapChange?.(nextMapId);

  // Do NOT teleport, reset score, or remount TrackManager.
  console.log(
    `[useExperienceWorld] Seamless map handoff ${fromMapId} → ${nextMapId} (segment ${segmentIndex})`,
  );
  return true;
}
