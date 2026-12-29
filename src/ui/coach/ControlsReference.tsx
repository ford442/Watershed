/**
 * ControlsReference.tsx — every control on every device, from the same binding
 * table the coach's prompts read (controlTable.ts), so a rebind shows in both.
 */
import { useEffect, useRef } from 'react';
import './coachStrings';
import { useT } from '../../i18n/useT';
import { useSettingsStore } from '../../systems/settings/useSettingsStore';
import { controlKeys, PROMPT_DEVICES, type ControlId } from './controlTable';

/** `steer` is `move`'s left and right, so it has no row of its own. */
export const REFERENCE_CONTROLS: readonly ControlId[] = [
  'look',
  'move',
  'jump',
  'sprint',
  'brake',
  'dodge',
  'bail',
  'paddleLeft',
  'paddleRight',
  'edge',
  'stroke',
  'roll',
  'climb',
  'portage',
  'pause',
  'fullscreen',
];

export function ControlsReference({ onBack }: { onBack: () => void }) {
  const t = useT();
  const keys = useSettingsStore((s) => s.bindings);
  const pad = useSettingsStore((s) => s.padBindings);
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    backRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') onBack();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onBack]);
  return (
    <div className="controls-reference">
      <button ref={backRef} type="button" className="pause-menu-settings-btn" onClick={onBack}>
        {t('controls.back')}
      </button>
      {/* Focusable so a keyboard can scroll it. */}
      <div className="controls-reference__scroll" role="region" aria-label={t('controls.title')} tabIndex={0}>
        <table>
          <caption>{t('controls.title')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('controls.action')}</th>
              {PROMPT_DEVICES.map((device) => (
                <th key={device} scope="col">
                  {t(`controls.${device}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {REFERENCE_CONTROLS.map((control) => (
              <tr key={control} data-control={control}>
                <th scope="row">{t(`control.${control}`)}</th>
                {PROMPT_DEVICES.map((device) => {
                  const labels = controlKeys(control, device, { keys, pad }, t);
                  return (
                    <td key={device} data-device={device}>
                      {labels.length === 0
                        ? t('bind.none')
                        : labels.map((label, i) => <kbd key={`${i}-${label}`}>{label}</kbd>)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="controls-reference__note">{t('controls.rebind')}</p>
    </div>
  );
}
