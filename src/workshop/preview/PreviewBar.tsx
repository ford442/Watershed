/**
 * PreviewBar — the live preview's controls (#658 B): on / off, pause / 1× / 4×, and how wide the
 * water is over the selected segment, now and at its highest. The floods themselves are set off
 * from the timeline's hazard row.
 */
import React from 'react';
import { useT } from '../../i18n/useT';
import { PREVIEW_SPEEDS, previewStore, usePreview, type PreviewSpeed } from './previewStore';

const SPEED_LABEL: Record<PreviewSpeed, 'workshop.preview.pause' | 'workshop.preview.speed'> = {
  0: 'workshop.preview.pause',
  1: 'workshop.preview.speed',
  4: 'workshop.preview.speed',
};

export function PreviewBar() {
  const t = useT();
  const enabled = usePreview((s) => s.enabled);
  const speed = usePreview((s) => s.speed);
  const status = usePreview((s) => s.status);
  const readout = usePreview((s) => s.readout);
  const button = (active: boolean) => (active ? 'workshop-viewbar-btn is-active' : 'workshop-viewbar-btn');

  let text = '';
  if (enabled && status === 'starting') text = t('workshop.preview.starting');
  else if (enabled && status === 'failed') text = t('workshop.preview.failed');
  else if (enabled && readout) {
    text = t('workshop.preview.widths', { now: readout.widthNow.toFixed(1), peak: readout.widthPeak.toFixed(1) });
  }
  const hazard = enabled ? readout?.hazard : null;

  return (
    <div className="ws-preview-bar" role="toolbar" aria-label={t('workshop.preview.bar')} data-revision={readout?.revision ?? 0}>
      <button type="button" className={button(enabled)} aria-pressed={enabled} onClick={() => previewStore.getState().setEnabled(!enabled)}>
        {t('workshop.preview.toggle')}
      </button>
      <div className="ws-preview-speeds" role="group" aria-label={t('workshop.preview.speed.group')}>
        {PREVIEW_SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            className={button(enabled && s === speed)}
            aria-pressed={s === speed}
            disabled={!enabled}
            onClick={() => previewStore.getState().setSpeed(s)}
          >
            {t(SPEED_LABEL[s], { speed: s })}
          </button>
        ))}
      </div>
      <span className="ws-preview-readout">{text}</span>
      {hazard && (
        <span className="ws-preview-hazard" role="status">
          {t(hazard.phase === 'active' ? 'workshop.preview.hazard.active' : 'workshop.preview.hazard.telegraph', {
            hazard: t(hazard.kind === 'flashFlood' ? 'workshop.preview.flashFlood' : 'workshop.preview.damRelease'),
          })}
        </span>
      )}
    </div>
  );
}
