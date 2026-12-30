/**
 * RaceHud — what the race adds to the run's HUD (#671): the countdown, the gap, and how the friend
 * is doing when that is not "racing".
 *
 * The gap ticks, so it is read by polling and written straight to its element, ten times a second;
 * a screen reader is told the friend's status, not every tenth. Ahead / behind is a glyph and a
 * word as well as a colour.
 */
import { useEffect, useRef, useState } from 'react';
import { formatSplit } from '../i18n/format';
import type { PlainKey, TFunction } from '../i18n/i18n';
import { useT } from '../i18n/useT';
import { isTouchInputMode } from '../input/touchMode';
import { formatRaceTimeMs } from '../systems/ghost/raceTimeFormat';
import { race, useRace } from './pageRace';
import type { RaceState, RunState } from './raceSession';
import { isLevel } from './raceText';

const POLL_MS = 100;
/** GO! stays up this long after the start. */
const GO_MS = 900;

function useTick(ms: number, on: boolean): void {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!on) return undefined;
    const timer = window.setInterval(() => tick((n) => n + 1), ms);
    return () => window.clearInterval(timer);
  }, [ms, on]);
}

function Countdown({ startAt }: { startAt: number }) {
  const t = useT();
  const [gone, setGone] = useState(false);
  useTick(POLL_MS, !gone);
  const left = startAt - performance.now();
  useEffect(() => {
    if (left <= -GO_MS) setGone(true);
  }, [left]);
  if (gone || left <= -GO_MS) return null;
  return (
    <p className="race-countdown" aria-live="assertive" data-testid="race-countdown">
      {left > 0 ? Math.ceil(left / 1000) : t('race.hud.go')}
    </p>
  );
}

function Gap() {
  const t = useT();
  useTick(POLL_MS, true);
  const gap = race.gap();
  if (!gap) return null;
  const level = isLevel(gap.gapMs);
  const ahead = gap.gapMs < 0;
  const delta = formatSplit(gap.gapMs / 1000);
  return (
    <p
      className="race-gap"
      role="img"
      aria-label={t('race.hud.gapAria', { delta })}
      data-testid="race-gap"
      data-state={level ? 'level' : ahead ? 'ahead' : 'behind'}
      data-kind={gap.kind}
      data-segment={gap.segment ?? ''}
      data-gap-ms={gap.gapMs}
    >
      <span aria-hidden="true">{level ? '●' : ahead ? '▼' : '▲'} </span>
      {delta}
      <span className="race-gap-word">{t(level ? 'race.hud.level' : ahead ? 'race.hud.ahead' : 'race.hud.behind')}</span>
    </p>
  );
}

const STANDING: Partial<Record<RunState['standing'], PlainKey>> = {
  paused: 'race.hud.paused',
  wipeout: 'race.hud.wipeout',
  left: 'race.hud.left',
  void: 'race.hud.void',
};

/** The one line worth saying about the friend, or the line to them, now. */
function statusText(t: TFunction, { line, mine, theirs, phase }: RaceState): string | null {
  if (mine.standing === 'void') return t('race.hud.myVoid');
  if (theirs.finishMs !== null) return t('race.hud.finished', { time: formatRaceTimeMs(theirs.finishMs) });
  if (line === 'lost') return t('race.hud.lost');
  if (phase !== 'loading' && line === 'quiet') return t('race.hud.quiet');
  const key = STANDING[theirs.standing];
  return key ? t(key) : null;
}

/** `worldUp`: the run's own world has been built, so what is missing is the friend's. */
function LoadingLine() {
  const t = useT();
  const worldUp = useRace().worldUp;
  return <p className="race-status" role="status">{t(worldUp ? 'race.hud.waiting' : 'race.hud.loading')}</p>;
}

/** A guest's race starts with no click of theirs, so the browser may not have handed over the mouse. */
function LookHint() {
  const t = useT();
  const [locked, setLocked] = useState(() => document.pointerLockElement !== null);
  const everLocked = useRef(locked);
  useEffect(() => {
    const onChange = () => {
      const now = document.pointerLockElement !== null;
      everLocked.current ||= now;
      setLocked(now);
    };
    document.addEventListener('pointerlockchange', onChange);
    return () => document.removeEventListener('pointerlockchange', onChange);
  }, []);
  if (locked || everLocked.current || isTouchInputMode()) return null;
  return <p className="race-look">{t('race.hud.look')}</p>;
}

export function RaceHud({ paused }: { paused: boolean }) {
  const t = useT();
  const state = useRace();
  const { phase, startAt, mine } = state;
  // The results have it from here (RaceResults.tsx).
  if (mine.finishMs !== null) return null;
  const status = statusText(t, state);
  return (
    <div className="race-hud" data-testid="race-hud" data-phase={phase}>
      {phase === 'racing' && startAt !== null && <Countdown startAt={startAt} />}
      <div className="race-slot">
        {phase === 'loading' && <LoadingLine />}
        {phase === 'racing' && <Gap />}
        {status && <p className="race-status" role="status" data-testid="race-status">{status}</p>}
        {!paused && <LookHint />}
      </div>
    </div>
  );
}
