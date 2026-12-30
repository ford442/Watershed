/**
 * CoachHud.tsx — the HUD's prompt channel, its own lazy chunk (GameHUD mounts it).
 *
 * One prompt at a time: the lesson that is up (systems/lessons), with its
 * progress and the word for how it went; otherwise a tip (coachTips.ts), the
 * first few times its situation happens on this device. Each prompt is a shape,
 * words and the key or button for the device in hand (controlTable.ts).
 *
 * Reads the run only: nothing here feeds the sim, so a run with the coach on and
 * off is the same run.
 */
import React, { useEffect, useRef, useState } from 'react';
import './coachStrings';
import { useT } from '../../i18n/useT';
import { gameEvents } from '../../systems/events/GameEvents';
import { getLessonView } from '../../systems/lessons/lessonRun';
import type { LessonControl, LessonDefinition, LessonId } from '../../systems/lessons/lessonTypes';
import { vehicleModeRun } from '../../vehicles/vehicleModeRun';
import { getActiveSurvivalState } from '../../systems/journey/runSession';
import { countTipShown, tipShownCount } from '../../systems/coach/coachStore';
import { useSettingsStore } from '../../systems/settings/useSettingsStore';
import { getComfort } from '../../systems/settings/comfortRuntime';
import { queryFlags } from '../../config/queryFlags';
import { isScriptedInputMode } from '../../input/scriptedRun';
import { WaterReadingHud } from '../../components/hud/lazyPanels';
import { controlKeys, type ControlId } from './controlTable';
import { usePromptDevice } from './usePromptDevice';
import { TIPS, TIP_LIMIT, TIP_SHOW_MS, risingTips, type TipId, type TipWatch } from './coachTips';

const LESSON_GLYPH: Readonly<Record<LessonId, string>> = {
  look: '◎',
  jump: '▲',
  tongue: '▼',
  cold: '❄',
  wipeout: '✕',
  paddle: '⇄',
  edge: '↔',
  overboard: '≈',
  roll: '↻',
};

type Flash = 'lesson.done' | 'lesson.skipped' | 'lesson.retry' | 'lesson.complete';
const FLASH_MS = 2200;

interface Shown {
  lesson: LessonDefinition | null;
  index: number;
  total: number;
  /** Progress in twentieths, so the bar re-renders only when it moves. */
  step: number;
}

const NONE: Shown = { lesson: null, index: 0, total: 0, step: 0 };
const QUIET: TipWatch = { canClimb: false, coreTemp: 1, swimCold: 0 };

/** A pixel-gate capture or a replay is not a player to coach. */
const silenced = (): boolean => (queryFlags().screenshot && !isScriptedInputMode()) || Boolean(queryFlags().replay);

export default function CoachHud(): React.ReactElement | null {
  const t = useT();
  const device = usePromptDevice();
  const keys = useSettingsStore((s) => s.bindings);
  const pad = useSettingsStore((s) => s.padBindings);
  const readWaterOn = useSettingsStore((s) => s.readWater);
  const [shown, setShown] = useState<Shown>(NONE);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [tip, setTip] = useState<TipId | null>(null);
  const flashTimer = useRef(0);
  const tipTimer = useRef(0);

  useEffect(() => {
    let lessonUp = false;
    let watch = QUIET;
    let raf = 0;

    const say = (next: Flash) => {
      setFlash(next);
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => setFlash(null), FLASH_MS);
    };
    const offerTip = (id: TipId) => {
      // A lesson says it already; a tip said often enough is not said again.
      if (lessonUp || silenced() || tipShownCount(id) >= TIP_LIMIT) return;
      // A scripted run is not the player learning: it shows the tip and counts nothing.
      if (!isScriptedInputMode()) countTipShown(id);
      setTip(id);
      window.clearTimeout(tipTimer.current);
      tipTimer.current = window.setTimeout(() => setTip(null), TIP_SHOW_MS);
    };

    // Run on `lesson-view`, so a beat comes up without waiting for a frame, and on each
    // frame for the progress bar.
    const followLesson = () => {
      const view = getLessonView();
      lessonUp = view.lesson !== null;
      const step = Math.round(view.progress * 20);
      setShown((prev) =>
        prev.lesson === view.lesson && prev.index === view.index && prev.total === view.total && prev.step === step
          ? prev
          : { lesson: view.lesson, index: view.index, total: view.total, step },
      );
    };

    const poll = () => {
      followLesson();
      const mode = vehicleModeRun();
      const next: TipWatch = {
        canClimb: mode.machine.mode === 'swimming' && mode.near,
        coreTemp: getActiveSurvivalState()?.coreTemp ?? 1,
        swimCold: mode.meters.cold,
      };
      for (const id of risingTips(watch, next)) offerTip(id);
      watch = next;
      raf = window.requestAnimationFrame(poll);
    };
    raf = window.requestAnimationFrame(poll);
    // The beat may have come up before this chunk mounted.
    followLesson();

    const offs = [
      gameEvents.on('lesson-view', followLesson),
      gameEvents.on('lesson-done', ({ skipped }) => say(skipped ? 'lesson.skipped' : 'lesson.done')),
      gameEvents.on('lesson-rewind', () => say('lesson.retry')),
      gameEvents.on('lessons-finished', () => say('lesson.complete')),
      gameEvents.on('kayak-roll', ({ phase }) => {
        if (phase === 'window') offerTip('roll');
        else setTip((up) => (up === 'roll' ? null : up));
      }),
      gameEvents.on('vehicle-mode', ({ to }) => {
        if (to === 'swimming') offerTip('swim');
        else if (to === 'raft' || to === 'reboarding') setTip((up) => (up === 'swim' || up === 'climb' ? null : up));
      }),
      gameEvents.on('portage-offer', () => offerTip('portage')),
      gameEvents.on('hazard-phase', ({ kind, phase }) => {
        if (kind === 'damRelease' && phase === 'telegraph') offerTip('damRelease');
      }),
      gameEvents.on('watershed-run-reset', () => {
        watch = QUIET;
        setTip(null);
      }),
    ];
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(flashTimer.current);
      window.clearTimeout(tipTimer.current);
      for (const off of offs) off();
    };
  }, []);

  const { lesson } = shown;
  const controls: readonly (ControlId | LessonControl)[] = lesson ? (lesson.controls ?? []) : tip ? TIPS[tip].controls : [];
  const text = lesson ? t(`lesson.prompt.${lesson.prompt}`) : tip ? t(`tip.${tip}`) : null;
  const glyph = lesson ? LESSON_GLYPH[lesson.id] : tip ? TIPS[tip].glyph : null;

  return (
    <>
      {lesson?.readWater && !readWaterOn && (
        <React.Suspense fallback={null}>
          <WaterReadingHud />
        </React.Suspense>
      )}
      {/* Always in the tree: a live region announces what is put into it. */}
      <div
        className="coach-hud"
        role="status"
        aria-live="polite"
        data-testid="coach-prompt"
        data-motion={getComfort().reducedMotion ? 'reduced' : 'full'}
        data-device={device}
        data-lesson={lesson?.id}
        data-tip={lesson ? undefined : (tip ?? undefined)}
      >
        {flash && (
          <p className="coach-hud__flash">
            <span aria-hidden="true">{flash === 'lesson.skipped' || flash === 'lesson.retry' ? '↺' : '✓'}</span> {t(flash)}
          </p>
        )}
        {text && (
          <div className="coach-hud__card">
            {lesson && <p className="coach-hud__count">{t('lesson.header', { index: shown.index + 1, total: shown.total })}</p>}
            <p className="coach-hud__text">
              <span className="coach-hud__glyph" aria-hidden="true">
                {glyph}
              </span>
              <span>{text}</span>
            </p>
            {controls.length > 0 && (
              <ul className="coach-hud__keys">
                {controls.map((control) => {
                  const labels = controlKeys(control, device, { keys, pad }, t);
                  if (labels.length === 0) return null;
                  return (
                    <li key={control} data-control={control}>
                      <span className="coach-hud__word">{t(`control.${control}`)}</span>
                      {labels.map((label, i) => (
                        // Two actions rebound to one key read the same: the position keys them.
                        <kbd key={`${i}-${label}`}>{label}</kbd>
                      ))}
                    </li>
                  );
                })}
              </ul>
            )}
            {lesson && (
              <div className="coach-hud__bar" aria-hidden="true">
                <div style={{ width: `${shown.step * 5}%` }} />
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
