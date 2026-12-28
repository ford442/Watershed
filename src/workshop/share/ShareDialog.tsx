/** The Workshop's Share / Export dialog: the text to copy and, for a share, the card a friend will see. */
import React from 'react';
import { useT } from '../../i18n/useT';
import { clock } from '../verify/VerifyStatus';

export type WorkshopModal = { kind: 'export'; json: string } | { kind: 'share'; url: string; timeSec: number; thumb?: string };

interface ShareDialogProps {
  modal: WorkshopModal;
  onClose: () => void;
  onCopied: (what: 'link' | 'json') => void;
}

export function ShareDialog({ modal, onClose, onCopied }: ShareDialogProps) {
  const t = useT();
  const share = modal.kind === 'share';
  const title = t(share ? 'workshop.share.title' : 'workshop.export.title');
  const text = share ? modal.url : modal.json;
  return (
    <div className="workshop-modal" role="dialog" aria-label={title}>
      <div className="workshop-modal-card">
        <div className="ws-modal-head">
          <h3>{title}</h3>
          <button type="button" className="workshop-icon-btn" onClick={onClose} aria-label={t('workshop.share.close')}>
            ×
          </button>
        </div>
        {share && (
          <div className="ws-share-card">
            {modal.thumb && <img src={modal.thumb} alt={t('workshop.share.thumbAlt')} width={160} height={90} />}
            <p>
              {t('workshop.share.verified', { time: clock(modal.timeSec) })} {t('workshop.share.note')}
            </p>
          </div>
        )}
        <textarea
          value={text}
          readOnly
          aria-label={title}
          className={share ? 'workshop-modal-text ws-modal-text--link' : 'workshop-modal-text ws-modal-text--json'}
        />
        <div className="ws-modal-actions">
          <button
            type="button"
            className="ws-btn"
            onClick={() => {
              navigator.clipboard?.writeText(text).then(
                () => onCopied(share ? 'link' : 'json'),
                (err: unknown) => console.warn('[Workshop] copy to clipboard failed', err),
              );
            }}
          >
            {t('workshop.share.copy')}
          </button>
          <button type="button" className="ws-btn" onClick={onClose}>
            {t('workshop.share.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
