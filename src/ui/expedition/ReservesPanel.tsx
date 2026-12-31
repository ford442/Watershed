/**
 * ReservesPanel.tsx — what is left: depth, warmth, the clock, the caches carried, and how far the
 * next fork is. In the corner the forecast strip has on a campaign map. Warmth and time move every
 * step, so they are written to the DOM four times a second, not rendered.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { formatNumber } from '../../i18n/format';
import { useT } from '../../i18n/useT';
import { getExpeditionView } from '../../systems/expedition/expeditionRun';
import { GRADE_GLYPH } from '../../systems/settings/access';
import { getForkReadout, subscribeForkReadout } from './forkReadout';
import { clockText, timeGrade, warmthGrade } from './reserveGrades';
import { useExpeditionView } from './useExpeditionView';

const POLL_MS = 250;

export function ReservesPanel() {
  const t = useT();
  const { depth, caches } = useExpeditionView();
  const { metres, best } = useSyncExternalStore(subscribeForkReadout, getForkReadout, getForkReadout);
  const warmthRow = useRef<HTMLDivElement>(null);
  const warmthState = useRef<HTMLSpanElement>(null);
  const warmthFill = useRef<HTMLDivElement>(null);
  const timeRow = useRef<HTMLDivElement>(null);
  const timeState = useRef<HTMLSpanElement>(null);
  const clock = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const write = () => {
      const { warmth, time } = getExpeditionView();
      const warm = warmthGrade(warmth);
      const late = timeGrade(time);
      if (warmthRow.current) warmthRow.current.dataset['grade'] = warm;
      if (warmthState.current) warmthState.current.textContent = `${GRADE_GLYPH[warm]} ${t(`expedition.warmth.${warm}`)}`;
      if (warmthFill.current) warmthFill.current.style.width = `${Math.round(warmth * 100)}%`;
      if (timeRow.current) timeRow.current.dataset['grade'] = late;
      if (timeState.current) timeState.current.textContent = `${GRADE_GLYPH[late]} ${t(`expedition.time.${late}`)}`;
      if (clock.current) clock.current.textContent = clockText(time);
    };
    write();
    const id = window.setInterval(write, POLL_MS);
    return () => window.clearInterval(id);
  }, [t]);

  return (
    <section className="xp-hud" aria-label={t('expedition.region')} data-testid="expedition-hud">
      <div className="xp-hud__head">
        <strong className="xp-hud__depth">{t('expedition.depth', { depth })}</strong>
        {best && <span className="xp-hud__best">{t('expedition.hud.best', { depth: best.depth })}</span>}
      </div>
      <div className="xp-hud__row" ref={warmthRow} data-grade="ok">
        <div className="xp-hud__label">
          {t('expedition.warmth')} <span className="hud-bar-state" ref={warmthState} />
        </div>
        <div className="survival-bar__track">
          <div className="survival-fill xp-hud__warmth" ref={warmthFill} />
        </div>
      </div>
      <div className="xp-hud__row" ref={timeRow} data-grade="ok">
        <div className="xp-hud__label">
          {t('expedition.time')} <span className="hud-bar-state" ref={timeState} />
        </div>
        <span className="xp-hud__clock" ref={clock} data-testid="expedition-clock" />
      </div>
      <div className="xp-hud__foot">
        {metres !== null && <span>{t('expedition.fork.in', { metres: formatNumber(metres) })}</span>}
        {caches > 0 && (
          <span className="xp-hud__caches">
            <span aria-hidden="true">◆ </span>
            {t('expedition.caches', { count: caches })}
          </span>
        )}
      </div>
    </section>
  );
}
