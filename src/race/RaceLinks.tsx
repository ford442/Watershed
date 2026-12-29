/**
 * RaceLinks — the two halves of signalling by hand (#671): a link to send (text, share sheet or QR
 * code) and a box to paste one into.
 */
import { useId, useState, type ReactNode } from 'react';
import { useT } from '../i18n/useT';
import { QrCode } from './QrCode';

interface SendLinkProps {
  link: string | null;
  /** Names the field. */
  label: string;
  qrLabel: string;
  children: ReactNode;
}

/** A link this page made, to be carried to the friend. `children`: what to do with it. */
export function SendLink({ link, label, qrLabel, children }: SendLinkProps) {
  const t = useT();
  const [copied, setCopied] = useState<string | null>(null);
  const id = useId();
  if (!link) return <p className="history-note" role="status">{t('race.invite.making')}</p>;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(link);
    } catch {
      // No clipboard here: select it, so the player's own copy takes it.
      (document.getElementById(id) as HTMLInputElement | null)?.select();
    }
  };
  return (
    <>
      <p className="history-line">{children}</p>
      <div className="race-link">
        <input id={id} className="race-input" type="text" readOnly value={link} aria-label={label} onFocus={(e) => e.target.select()} />
        <button type="button" className="journey-btn" onClick={() => void copy()}>
          {copied === link ? t('race.link.copied') : t('race.link.copy')}
        </button>
        {'share' in navigator && (
          <button type="button" className="journey-btn" onClick={() => void navigator.share({ url: link }).catch(() => {})}>
            {t('race.link.share')}
          </button>
        )}
      </div>
      <QrCode text={link} label={qrLabel} />
    </>
  );
}

/** A link from the friend that arrived as text. */
export function PasteLink({ onOpen }: { onOpen: (link: string) => void }) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState('');
  return (
    <form
      className="race-link"
      onSubmit={(e) => {
        e.preventDefault();
        onOpen(text);
        setText('');
      }}
    >
      <label className="race-label" htmlFor={id}>{t('race.paste.label')}</label>
      <input id={id} className="race-input" type="text" autoComplete="off" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      <button type="submit" className="journey-btn" disabled={text.trim() === ''}>{t('race.paste.open')}</button>
    </form>
  );
}
