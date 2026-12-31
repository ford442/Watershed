/**
 * Options → General → Graphics: the quality preset (#559 C, from `SettingsPanel.tsx`).
 */
import React from 'react';
import { useT } from '../../i18n/useT';
import { useSettingsStore } from '../../systems/settings/useSettingsStore';
import { editQuery } from '../../config/queryFlags';
import { flushStore } from '../../systems/persistence/store';
import { QUALITY_LABELS, type SettingsQuality } from '../../systems/settings/settingsDerive';

/** The benchmark (src/bench/) is a page of its own: this one reloads as it. */
async function openBenchmark(): Promise<void> {
  await flushStore();
  editQuery((params) => params.set('bench', '1'));
  window.location.reload();
}

export const GraphicsSection: React.FC = () => {
  const t = useT();
  const quality = useSettingsStore((s) => s.quality);
  const setQuality = useSettingsStore((s) => s.setQuality);

  return (
    <section className="settings-panel-section" aria-label={t('settings.graphics.section')}>
      <h3 className="settings-panel-section-title">{t('settings.graphics.section')}</h3>
      <div className="settings-panel-row">
        <label className="settings-panel-label">{t('settings.graphics.quality')}</label>
        <div className="settings-panel-quality-buttons">
          {(Object.keys(QUALITY_LABELS) as SettingsQuality[]).map((q) => (
            <button
              key={q}
              type="button"
              className={`settings-panel-quality-btn ${quality === q ? 'active' : ''}`}
              onClick={() => setQuality(q)}
              aria-pressed={quality === q}
            >
              {t(QUALITY_LABELS[q])}
            </button>
          ))}
        </div>
      </div>
      <p className="settings-panel-note">{t('settings.graphics.note')}</p>
      <div className="settings-panel-row">
        <button type="button" className="settings-panel-binding-btn" onClick={() => void openBenchmark()}>
          {t('settings.graphics.bench')}
        </button>
      </div>
      <p className="settings-panel-note">{t('settings.graphics.benchNote')}</p>
    </section>
  );
};
