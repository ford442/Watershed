/** Options → General → Display: the fullscreen toggle (also on the F key). */
import { useSyncExternalStore } from 'react';
import { useT } from '../../i18n/useT';
import { fullscreenAvailable, isFullscreen, subscribeFullscreen, toggleFullscreen } from '../../platform/fullscreen';

export function DisplaySection() {
  const t = useT();
  const full = useSyncExternalStore(subscribeFullscreen, isFullscreen, isFullscreen);
  if (!fullscreenAvailable()) return null;
  return (
    <section className="settings-panel-section" aria-label={t('settings.display.section')}>
      <h3 className="settings-panel-section-title">{t('settings.display.section')}</h3>
      <div className="settings-panel-row">
        <button type="button" className="settings-panel-quality-btn" aria-pressed={full} onClick={toggleFullscreen}>
          {t('settings.display.fullscreen')}
        </button>
      </div>
      <p className="settings-panel-note">{t('settings.display.note')}</p>
    </section>
  );
}
