import { useGameStore } from '../GameState';
import { resetLaunchScoringSession, cancelLaunch } from './LaunchScoringSession';
import { getRunBest, updateRunBest } from '../persistence/PersistenceSystem';
import { persistGhostRecording, startGhostRecording } from '../ghost/GhostRecorder';
import { tapRunReset } from '../runRecord/runRecordTap';
import { getActiveRunKey } from '../../utils/runContext';
import { launchHourScoreMultiplier } from '../map/flowForecast';
import {
  CACHE_LOST_PENALTY,
  PORTAGE_FAIL_PENALTY,
  pendingRetrievalBonus,
} from '../survival/portageCache';
import { getRunSession, markCacheBonusAwarded, getJourneyResultsSummary } from '../journey/runSession';
import { gameEvents } from '../events/GameEvents';
import type { ComboLabelKey, RewardLabelKey } from '../GameState';
import { defineRunState } from '../../sim/core/runScope';

const HIGH_SPEED_THRESHOLD = 15;
const RESET_SPEED_THRESHOLD = 8;
const MULTIPLIER_INTERVAL = 5;
const MAX_MULTIPLIER = 10;
const MAX_FRAME_DELTA = 0.1;
const DODGE_BONUS = 200;
const WATERFALL_BONUS = 500;
/** Score points per upright raft meter at journey end. */
const UPRIGHT_DISTANCE_SCORE_PER_METER = 2;

/** Combo flash catalog keys (#566: the HUD translates). */
const COMBO_LABELS: Record<number, ComboLabelKey> = {
  2: 'score.comboFlowState',
  4: 'score.comboOnFire',
  6: 'score.comboUnstoppable',
  8: 'score.comboLegendary',
};

/** Notification ids: a counter, not a timestamp (two in one ms would collide). */
const scoreState = defineRunState('score-system', () => ({
  nextNotificationId: 1,
  highSpeedAccum: 0,
  belowResetAccum: 0,
  comboFlashRemaining: 0,
}));

function maybeBeatHighScore(score: number): number {
  const state = useGameStore.getState();
  const floored = Math.floor(score);
  if (floored <= state.highScore) return state.highScore;

  const runKey = getActiveRunKey();
  updateRunBest(runKey, { bestScore: floored });
  persistGhostRecording(runKey);
  return floored;
}

export function resetScoreSystemState(): void {
  const sc = scoreState();
  sc.highSpeedAccum = 0;
  sc.belowResetAccum = 0;
  sc.comboFlashRemaining = 0;
  resetLaunchScoringSession();

  const runKey = getActiveRunKey();
  const best = getRunBest(runKey);
  useGameStore.setState({
    score: 0,
    multiplier: 1,
    topSpeed: 0,
    comboLabelKey: null,
    highScore: best.bestScore,
    launchPopup: null,
    latestReward: null,
  });

  startGhostRecording();
  // The run's start begins its `.wsrun` step log; a later reset (a respawn) is a mark in it.
  tapRunReset();
  gameEvents.emit('watershed-run-reset', {});
}

export { cancelLaunch };

export function tickScoreSystem(deltaTime: number, speed: number): void {
  const sc = scoreState();
  const dt = Math.min(Math.max(deltaTime, 0), MAX_FRAME_DELTA);
  if (dt <= 0) return;

  const state = useGameStore.getState();
  if (state.isPaused || state.isWipeout) return;

  const score = state.score + speed * dt * Math.max(1, state.multiplier);
  let multiplier = state.multiplier;
  const topSpeed = Math.max(state.topSpeed, speed);
  let comboLabelKey = state.comboLabelKey;
  let highScore = state.highScore;

  if (speed >= HIGH_SPEED_THRESHOLD) {
    sc.highSpeedAccum += dt;
    sc.belowResetAccum = 0;
    const targetMultiplier = Math.min(
      MAX_MULTIPLIER,
      1 + Math.floor(sc.highSpeedAccum / MULTIPLIER_INTERVAL)
    );
    if (targetMultiplier !== multiplier) {
      multiplier = targetMultiplier;
      comboLabelKey = COMBO_LABELS[targetMultiplier] ?? null;
      sc.comboFlashRemaining = comboLabelKey ? 1.2 : 0;
    }
  } else if (speed < RESET_SPEED_THRESHOLD) {
    sc.belowResetAccum += dt;
    if (sc.belowResetAccum >= 0.5) {
      sc.highSpeedAccum = 0;
      sc.belowResetAccum = 0;
      if (multiplier !== 1 || comboLabelKey) {
        multiplier = 1;
        comboLabelKey = null;
      }
      sc.comboFlashRemaining = 0;
    }
  } else {
    sc.belowResetAccum = 0;
  }

  if (sc.comboFlashRemaining > 0) {
    sc.comboFlashRemaining = Math.max(0, sc.comboFlashRemaining - dt);
    if (sc.comboFlashRemaining === 0) comboLabelKey = null;
  }

  if (score > highScore) {
    highScore = maybeBeatHighScore(score);
  }

  useGameStore.setState({
    score,
    multiplier,
    topSpeed,
    comboLabelKey,
    highScore,
  });
}

function addScoreBonus(points: number): void {
  const state = useGameStore.getState();
  if (state.isWipeout) return;

  const delta = points * Math.max(1, state.multiplier);
  const score = state.score + delta;
  const highScore = score > state.highScore ? maybeBeatHighScore(score) : state.highScore;
  useGameStore.setState({ score, highScore });
}

export function awardWaterfallBonus(): void {
  addScoreBonus(WATERFALL_BONUS);
}

export function awardDodgeBonus(): void {
  addScoreBonus(DODGE_BONUS);
}

/** Survive HighFlow / Flooded / WashedOut without wipeout — points from forecast effects table. */
export function awardFloodSurviveBonus(points: number, segmentState?: string): void {
  const sc = scoreState();
  if (points <= 0) return;
  const state = useGameStore.getState();
  if (state.isWipeout) return;

  const multiplier = segmentState ? launchHourScoreMultiplier(segmentState) : 1;
  const scaled = Math.round(points * multiplier);
  addScoreBonus(scaled);
  useGameStore.setState({
    latestReward: {
      tier: 'FloodSurvive',
      score: scaled,
      clean: true,
      id: sc.nextNotificationId++,
      labelKey: multiplier > 1 ? 'score.floodSurviveMultiplier' : 'score.floodSurvive',
      ...(multiplier > 1 ? { labelMultiplier: multiplier } : {}),
    },
  });
}

export function awardCacheRetrievalBonus(segmentIndex: number): void {
  const sc = scoreState();
  const session = getRunSession();
  if (!session) return;
  if (!markCacheBonusAwarded(segmentIndex)) return;

  const bonus = pendingRetrievalBonus(session.portageCache, segmentIndex);
  if (bonus <= 0) return;

  addScoreBonus(bonus);
  useGameStore.setState({
    latestReward: {
      tier: 'CacheRetrieve',
      score: bonus,
      clean: true,
      id: sc.nextNotificationId++,
      labelKey: 'score.cacheRetrieved',
    },
  });
}

export function applySurvivalPenalty(points: number, labelKey: RewardLabelKey): void {
  const sc = scoreState();
  const state = useGameStore.getState();
  if (state.isWipeout) return;

  const nextScore = Math.max(0, state.score - points);
  useGameStore.setState({
    score: nextScore,
    latestReward: {
      tier: 'SurvivalPenalty',
      score: -points,
      clean: false,
      id: sc.nextNotificationId++,
      labelKey,
    },
  });
}

export function applyCacheLostPenalty(lostCount: number): void {
  if (lostCount <= 0) return;
  applySurvivalPenalty(lostCount * CACHE_LOST_PENALTY, 'score.gearLost');
}

export function applyPortageFailPenalty(): void {
  applySurvivalPenalty(PORTAGE_FAIL_PENALTY, 'score.portageFailed');
}

/** Commit journey-end score to per-run persistence. */
export function commitJourneyScore(): void {
  const sc = scoreState();
  const summary = getJourneyResultsSummary();
  if (summary && summary.uprightDistanceMeters > 0) {
    const uprightBonus = Math.floor(summary.uprightDistanceMeters * UPRIGHT_DISTANCE_SCORE_PER_METER);
    if (uprightBonus > 0) {
      addScoreBonus(uprightBonus);
      useGameStore.setState({
        latestReward: {
          tier: 'UprightRun',
          score: uprightBonus,
          clean: true,
          id: sc.nextNotificationId++,
          labelKey: 'score.uprightRun',
        },
      });
    }
  }

  const { score, highScore } = useGameStore.getState();
  const floored = Math.floor(score);
  if (floored > highScore) {
    const next = maybeBeatHighScore(score);
    useGameStore.setState({ highScore: next });
  }
}
