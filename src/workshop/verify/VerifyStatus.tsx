/**
 * VerifyStatus — one line on the last Verify river (#611 B): running, the
 * novice's outcome (finish time and falls, or where and why it stopped), or why
 * it could not run; and whether the river changed since. The marks themselves
 * are on the timeline's Verify row.
 */
import React from 'react';
import type { LevelData } from '../../systems/map/MapSystem.types';
import type { VerifyState } from './useVerifyRiver';

const clock = (sec: number): string => {
  const whole = Math.round(sec);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

export function VerifyStatus({ state, level }: { state: VerifyState; level: LevelData }) {
  let text = '';
  if (state.status === 'running') text = 'Verifying: the novice pilot is running this river headless…';
  else if (state.status === 'failed') text = `Verify failed: ${state.error}`;
  else if (state.status === 'done') {
    const r = state.result;
    const falls = r.deaths.length;
    const fallText = falls === 0 ? 'no falls' : falls === 1 ? '1 fall' : `${falls} falls`;
    const where = level.segments.findIndex((s) => s.index === r.furthestSegment) + 1;
    const why = r.stop === 'gave-up' ? 'gave up' : r.stop === 'stalled' ? 'got stuck' : 'ran out of time';
    text = r.finished && r.timeSec !== null
      ? `Verified: the novice finished in ${clock(r.timeSec)} with ${fallText}.`
      : `Verified: the novice ${why} at segment ${where > 0 ? where : r.furthestSegment + 1} (${fallText}). Its marks are on the timeline.`;
    if (!level.segments.some((s) => s.journeyComplete)) text += ' This river has no finish: tick Journey complete on its last segment.';
    if (state.level !== level) text += ' The river changed since; verify again.';
  }
  return (
    <p className={`ws-verify-status is-${state.status}`} role="status">
      {text}
    </p>
  );
}
