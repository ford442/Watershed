import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getBrowserRun } from './runScope';
import { restartBrowserRun, runFootprint } from './browserRestart';
import { initShelfLaunchScoringListener } from '../../systems/score/LaunchScoringSession';
import { initLaunchRewardListener } from '../../systems/score/launchRewards';
import { initSplitRecordingListener } from '../../systems/ghost/SplitRecorder';
import { initRunFinishListener } from '../../systems/ghost/runFinish';
import { initStoneTallyListener } from '../../systems/journey/finishStones';
import { useGameStore } from '../../systems/GameState';
import { useSessionStore } from '../../systems/session/sessionStore';
import { gameEvents } from '../../systems/events/GameEvents';

/** What `Experience` attaches when it mounts. */
function mountExperience(): void {
  initShelfLaunchScoringListener();
  initLaunchRewardListener();
  initSplitRecordingListener();
  initRunFinishListener();
  initStoneTallyListener();
}

describe('restarting the browser run', () => {
  beforeEach(() => { restartBrowserRun(); });
  afterEach(() => { restartBrowserRun(); });

  it('N restarts leave no growth in live runs, slots or listeners', () => {
    mountExperience();
    const first = runFootprint();
    expect(first.listeners).toBeGreaterThan(0);
    const before = getBrowserRun();
    for (let i = 0; i < 12; i += 1) {
      const old = getBrowserRun();
      const next = restartBrowserRun();
      expect(old.disposed).toBe(true);
      expect(next).not.toBe(old);
      expect(next.disposed).toBe(false);
      mountExperience();
    }
    const last = runFootprint();
    expect(last.liveRuns).toBe(first.liveRuns);
    expect(last.slots).toBeLessThanOrEqual(first.slots);
    expect(last.listeners).toBe(first.listeners);
    expect(before.slots.length).toBe(0);
  });

  it('keeps what is the player\'s: graphics settings, render scale and the ghost toggle', () => {
    const { settings, renderScale } = useSessionStore.getState();
    useSessionStore.getState().setSettings({ quality: 'ultra' });
    useSessionStore.getState().setRenderScale(0.7);
    useSessionStore.getState().setGhostEnabled(false);
    restartBrowserRun();
    expect(useSessionStore.getState()).toMatchObject({ settings: { quality: 'ultra' }, renderScale: 0.7, ghostEnabled: false });
    useSessionStore.setState({ settings, renderScale, ghostEnabled: true });
  });

  it('the new run starts from a clean store and bus', () => {
    mountExperience();
    useGameStore.setState({ currentSegmentIndex: 7 });
    let heard = 0;
    gameEvents.on('watershed-run-reset', () => { heard += 1; });
    restartBrowserRun();
    expect(useGameStore.getState().currentSegmentIndex).toBe(0);
    gameEvents.emit('watershed-run-reset', {});
    expect(heard).toBe(0);
  });
});
