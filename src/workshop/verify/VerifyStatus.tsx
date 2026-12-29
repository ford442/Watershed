/**
 * VerifyStatus — one line on Verify (#611 B; inline since #658 C): waiting for
 * the edit to settle, running, the novice's outcome (finish time and falls, or
 * where and why it stopped), or why it could not run — and whether the river may
 * be shared. The marks themselves are on the timeline's Verify row and in the viewport.
 */
import React from 'react';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { useT } from '../../i18n/useT';
import type { VerifyState } from './useVerifyRiver';

export const clock = (sec: number): string => {
  const whole = Math.round(sec);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** A segment index as the timeline numbers it (1-based position). */
export const segmentNumber = (level: LevelData, index: number): number => {
  const at = level.segments.findIndex((s) => s.index === index);
  return at >= 0 ? at + 1 : index + 1;
};

export function VerifyStatus({ state, level, blocked }: { state: VerifyState; level: LevelData; blocked: boolean }) {
  const t = useT();
  let text: string;
  if (blocked) text = t('workshop.verify.blocked');
  else if (state.status === 'idle') text = t('workshop.verify.waiting');
  else if (state.status === 'running') text = t('workshop.verify.running');
  else if (state.status === 'failed') text = t('workshop.verify.failed', { error: state.error });
  else {
    const r = state.result;
    const falls = t('workshop.verify.falls', { count: r.deaths.length });
    if (r.finished && r.timeSec !== null) text = t('workshop.verify.finished', { time: clock(r.timeSec), falls });
    else {
      const why =
        r.stop === 'gave-up' ? 'workshop.verify.gaveUp' : r.stop === 'stalled' ? 'workshop.verify.stalled' : 'workshop.verify.outOfTime';
      text = t(why, { segment: segmentNumber(level, r.furthestSegment), falls });
    }
    if (r.lessons) {
      const { done, total, skipped } = r.lessons;
      text += ` ${t('workshop.verify.lessons', { done, total })}`;
      if (skipped > 0) text += ` ${t('workshop.verify.lessonsSkipped', { skipped })}`;
    }
    // A taught run ends on its last lesson, not on a finish segment.
    if (!r.lessons && !level.segments.some((s) => s.journeyComplete)) text += ` ${t('workshop.verify.noFinish')}`;
  }
  const ok = state.status === 'done' && state.result.finished;
  return (
    <p className={`ws-verify-status is-${blocked ? 'idle' : ok || state.status !== 'done' ? state.status : 'red'}`} role="status">
      {text}
    </p>
  );
}
