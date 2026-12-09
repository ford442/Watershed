import { useEffect, useRef } from 'react';
import { useGameStore } from '../../systems/GameState';
import { getActiveSurvivalModifiers, getActiveSurvivalState, getRunSession } from '../../systems/journey/runSession';
import { useT } from '../../i18n/useT';
import { GRADE_GLYPH, WET_GLYPH, exposureGrade, staminaGrade, wetnessStep } from '../../systems/settings/access';

/**
 * Write a bar's state (#558 C.1): `data-grade` picks the palette colour in CSS,
 * and the label carries a shape and a word, so the state never rests on colour.
 * Touches the DOM only when the state changes.
 */
function writeBarState(bar: HTMLElement | null, label: HTMLElement | null, grade: string, text: string): void {
  if (!bar || bar.dataset['grade'] === grade) return;
  bar.dataset['grade'] = grade;
  if (label) label.textContent = text;
}

/** Stamina, wetness and exposure bars: imperative DOM mutation, no per-frame re-render. */
export function SurvivalBars() {
  const t = useT();
  // The latest `t` for the store subscription and the rAF tick, which outlive renders.
  const tRef = useRef(t);
  const staminaFillRef = useRef<HTMLDivElement>(null);
  const staminaBarRef = useRef<HTMLDivElement>(null);
  const exhaustedRef = useRef(false);

  const staminaStateRef = useRef<HTMLSpanElement>(null);
  const wetnessFillRef = useRef<HTMLDivElement>(null);
  const exposureFillRef = useRef<HTMLDivElement>(null);
  const wetnessBarRef = useRef<HTMLDivElement>(null);
  const exposureBarRef = useRef<HTMLDivElement>(null);
  const wetnessStateRef = useRef<HTMLSpanElement>(null);
  const exposureStateRef = useRef<HTMLSpanElement>(null);
  const prevStaminaGradeRef = useRef<string | null>(null);

  useEffect(() => {
    tRef.current = t;
    // A language change rewrites every bar's word on its next tick.
    for (const bar of [staminaBarRef.current, wetnessBarRef.current, exposureBarRef.current]) {
      if (bar) delete bar.dataset['grade'];
    }
    prevStaminaGradeRef.current = null;
  }, [t]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const survival = getActiveSurvivalState();
      const mods = getActiveSurvivalModifiers();
      const wetFill = wetnessFillRef.current;
      const exposureFill = exposureFillRef.current;

      if (survival && wetFill) {
        wetFill.style.width = `${Math.round(survival.wetness * 100)}%`;
        const step = wetnessStep(survival.wetness);
        writeBarState(
          wetnessBarRef.current,
          wetnessStateRef.current,
          step,
          `${WET_GLYPH[step]} ${tRef.current(`hud.wet.${step}`)}`,
        );
      }

      if (mods && exposureFill) {
        const stress = mods.exposureStress;
        exposureFill.style.width = `${Math.round(stress * 100)}%`;
        const grade = exposureGrade(stress);
        writeBarState(
          exposureBarRef.current,
          exposureStateRef.current,
          grade,
          `${GRADE_GLYPH[grade]} ${tRef.current(`hud.exposure.${grade}`)}`,
        );
      }

      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    let prevStamina = useGameStore.getState().sprintStamina;

    const unsub = useGameStore.subscribe((state) => {
      const stamina = state.sprintStamina;
      if (stamina === prevStamina) return;
      prevStamina = stamina;

      const fill = staminaFillRef.current;
      const bar = staminaBarRef.current;
      if (!fill || !bar) return;

      fill.style.width = `${Math.round(stamina * 100)}%`;
      const grade = staminaGrade(stamina);
      if (grade !== prevStaminaGradeRef.current) {
        prevStaminaGradeRef.current = grade;
        writeBarState(bar, staminaStateRef.current, grade, `${GRADE_GLYPH[grade]} ${tRef.current(`hud.stamina.${grade}`)}`);
      }

      const nowExhausted = stamina === 0;
      if (nowExhausted !== exhaustedRef.current) {
        exhaustedRef.current = nowExhausted;
        bar.classList.toggle('stamina-bar--exhausted', nowExhausted);
      }
    });
    return unsub;
  }, []);

  return (
      <div className="survival-hud-stack">
        <div className="stamina-bar" ref={staminaBarRef} data-grade="ok">
          <div className="stamina-bar__label">
            {t('hud.sprint')}{' '}
            <span className="hud-bar-state" ref={staminaStateRef}>
              {GRADE_GLYPH.ok} {t('hud.stamina.ok')}
            </span>
          </div>
          <div className="stamina-bar__track">
            <div className="stamina-fill" ref={staminaFillRef} style={{ width: '100%' }} />
          </div>
        </div>

        {getRunSession() && (
          <>
            <div className="survival-bar survival-bar--wet" ref={wetnessBarRef}>
              <div className="survival-bar__label">
                {t('hud.wet')} <span className="hud-bar-state" ref={wetnessStateRef} />
              </div>
              <div className="survival-bar__track">
                <div className="survival-fill" ref={wetnessFillRef} style={{ width: '0%' }} />
              </div>
            </div>
            <div className="survival-bar survival-bar--exposure" ref={exposureBarRef}>
              <div className="survival-bar__label">
                {t('hud.exposure')} <span className="hud-bar-state" ref={exposureStateRef} />
              </div>
              <div className="survival-bar__track">
                <div className="survival-fill" ref={exposureFillRef} style={{ width: '0%' }} />
              </div>
            </div>
          </>
        )}
      </div>
  );
}
