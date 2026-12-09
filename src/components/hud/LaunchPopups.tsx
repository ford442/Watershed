import { useEffect, useRef } from 'react';
import { useGameStore } from '../../systems/GameState';
import { getActiveLaunchAirSeconds } from '../../systems/score/LaunchScoringSession';
import { useT } from '../../i18n/useT';
import { airTimeParts, writeAirTime, type AirTimeWriter } from '../hudAirTime';

/**
 * Shelf launch popups — imperative DOM + CSS animation; no per-frame React state.
 */
export function LaunchPopups() {
  const t = useT();
  // The latest `t` for the store subscription and the rAF tick, which outlive renders.
  const tRef = useRef(t);
  const launchPopupRef = useRef<HTMLDivElement>(null);
  const rewardPopupRef = useRef<HTMLDivElement>(null);
  const launchAirTimeRef = useRef<HTMLDivElement>(null);
  // Air-time text split once per locale; the tick only concatenates (hudAirTime.ts).
  const airWriterRef = useRef<AirTimeWriter | null>(null);

  useEffect(() => {
    tRef.current = t;
    airWriterRef.current = { parts: airTimeParts(t), bucket: -1 };
  }, [t]);
  const showTransientPopup = (
    element: HTMLDivElement | null,
    timerRef: { current: number | null },
    text: string,
    className: string,
  ) => {
    if (!element) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    element.textContent = text;
    element.classList.remove('launch-popup--visible', 'air-reward-popup--visible');
    // Force reflow so repeated launches retrigger the animation.
    void element.offsetWidth;
    element.classList.add(className, `${className}--visible`);
    timerRef.current = window.setTimeout(() => {
      element.classList.remove(`${className}--visible`);
      timerRef.current = null;
    }, 1400);
  };

  useEffect(() => {
    // The popups' pending hide timers. Owned by this effect (not component refs), so
    // the cleanup clears exactly the timers this subscription started.
    const launchPopupTimerRef: { current: number | null } = { current: null };
    const rewardPopupTimerRef: { current: number | null } = { current: null };
    let prevLaunchPopup = useGameStore.getState().launchPopup;
    let prevReward = useGameStore.getState().latestReward;

    const unsub = useGameStore.subscribe((state) => {
      const popup = state.launchPopup;
      if (popup && popup !== prevLaunchPopup) {
        showTransientPopup(
          launchPopupRef.current,
          launchPopupTimerRef,
          tRef.current(popup.labelKey),
          'launch-popup',
        );
      }
      prevLaunchPopup = popup;

      const reward = state.latestReward;
      if (reward && reward !== prevReward && reward.score > 0) {
        const tr = tRef.current;
        const score = String(reward.score);
        showTransientPopup(
          rewardPopupRef.current,
          rewardPopupTimerRef,
          reward.clean ? tr('hud.rewardClean', { score }) : tr('hud.reward', { score }),
          'air-reward-popup',
        );
      }
      prevReward = reward;
    });

    return () => {
      unsub();
      if (launchPopupTimerRef.current !== null) {
        window.clearTimeout(launchPopupTimerRef.current);
      }
      if (rewardPopupTimerRef.current !== null) {
        window.clearTimeout(rewardPopupTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const el = launchAirTimeRef.current;
      const writer = airWriterRef.current;
      if (el && writer) writeAirTime(el, getActiveLaunchAirSeconds(), writer);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, []);

  return (
    <>
      <div ref={launchPopupRef} className="launch-popup" aria-live="polite" />
      <div ref={launchAirTimeRef} className="launch-airtime-hud" aria-live="polite" />
      <div ref={rewardPopupRef} className="air-reward-popup" aria-live="polite" />
    </>
  );
}
