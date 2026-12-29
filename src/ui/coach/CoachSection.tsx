/**
 * Options → General → Coaching tips: forget what has been taught, so the tips
 * and the First Descent offer come round again.
 */
import { useState } from 'react';
import './coachStrings';
import { useT } from '../../i18n/useT';
import { resetCoachMemory } from '../../systems/coach/coachStore';

export function CoachSection() {
  const t = useT();
  const [done, setDone] = useState(false);
  return (
    <section className="settings-panel-section" aria-label={t('coach.reset.label')}>
      <h3 className="settings-panel-section-title">{t('coach.reset.label')}</h3>
      <div className="settings-panel-row">
        <button
          type="button"
          className="settings-panel-quality-btn"
          data-testid="coach-reset"
          onClick={() => {
            resetCoachMemory();
            setDone(true);
          }}
        >
          {t('coach.reset.button')}
        </button>
      </div>
      {done && (
        <p className="settings-panel-note" role="status">
          {t('coach.reset.done')}
        </p>
      )}
    </section>
  );
}
