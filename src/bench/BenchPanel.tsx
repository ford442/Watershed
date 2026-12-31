/**
 * BenchPanel — the benchmark's own screen (#683 A): a bar while it runs, then the result, the
 * preset it recommends and the report to copy. It covers the page, so nothing behind it is clicked.
 */
import { useId, useState } from 'react';
import { formatFixed, formatPercent } from '../i18n/format';
import { settingsQualityToLOD } from '../systems/settings/settingsDerive';
import { useSettingsStore } from '../systems/settings/useSettingsStore';
import { reportText, type BenchReport } from './benchReport';
import { useBenchStore } from './benchStore';
import { useBenchText } from './benchText';
import '../styles/bench.css';

export interface BenchActions {
  acceptPreset: (quality: BenchReport['recommendation']['preset']) => void;
  again: () => void;
  leave: () => void;
}

function Running({ onStop }: { onStop: () => void }) {
  const t = useBenchText();
  const step = useBenchStore((s) => s.step);
  return (
    <section className="bench-bar" aria-label={t('title')}>
      <div className="bench-bar__text">
        <strong>{t('title')}</strong>
        <span>
          {step
            ? t('running', {
                done: step.done + 1,
                total: step.total,
                pose: t(`pose.${step.pose.id}`),
                preset: t(`preset.${step.preset}`),
              })
            : t('starting')}
        </span>
      </div>
      <progress aria-label={t('title')} max={step?.total ?? 1} value={step?.done ?? 0} />
      <button type="button" onClick={onStop}>{t('stop')}</button>
    </section>
  );
}

function CellTable({ report }: { report: BenchReport }) {
  const t = useBenchText();
  return (
    <div className="bench-table" tabIndex={0} role="group" aria-label={t('resultTitle')}>
      <table>
        <thead>
          <tr>
            {(['pose', 'preset', 'fps', 'low', 'gpu', 'scale'] as const).map((col) => (
              <th key={col} scope="col">{t(`col.${col}`)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.cells.map((cell) => (
            <tr key={`${cell.pose}-${cell.preset}`}>
              <th scope="row">{t(`pose.${cell.pose}`)}</th>
              <td>{t(`preset.${cell.preset}`)}</td>
              <td>{formatFixed(cell.frame.p50 > 0 ? 1000 / cell.frame.p50 : 0, 0)}</td>
              <td>{formatFixed(cell.low1Fps, 0)}</td>
              <td>{cell.gpu ? formatFixed(cell.gpu.p50, 1) : '–'}</td>
              <td>{cell.heldScale === null ? '–' : formatPercent(cell.heldScale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Result({ report, actions }: { report: BenchReport; actions: BenchActions }) {
  const t = useBenchText();
  const quality = useSettingsStore((s) => s.quality);
  const [copied, setCopied] = useState(false);
  const id = useId();
  const text = reportText(report);
  const { preset, verdict } = report.recommendation;
  const name = t(`preset.${settingsQualityToLOD(preset)}`);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // No clipboard here: select it, so the player's own copy takes it.
      (document.getElementById(id) as HTMLTextAreaElement | null)?.select();
    }
  };
  return (
    <section className="bench-result" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('resultTitle')}</h2>
      <p>{t(`verdict.${verdict}`, { preset: name })}</p>
      {quality === preset ? (
        <p className="bench-note" role="status">{t('inUse', { preset: name })}</p>
      ) : (
        <button type="button" className="bench-primary" autoFocus onClick={() => actions.acceptPreset(preset)}>
          {t('use', { preset: name })}
        </button>
      )}
      <CellTable report={report} />
      <label htmlFor={id}>{t('report')}</label>
      <textarea id={id} readOnly value={text} rows={8} onFocus={(e) => e.target.select()} />
      <p className="bench-note">{t('private')}</p>
      <div className="bench-actions">
        <button type="button" onClick={() => void copy()}>{copied ? t('copied') : t('copy')}</button>
        <button type="button" onClick={actions.again}>{t('again')}</button>
        <button type="button" onClick={actions.leave}>{t('leave')}</button>
      </div>
    </section>
  );
}

export function BenchPanel({ actions }: { actions: BenchActions }) {
  const t = useBenchText();
  const { phase, report } = useBenchStore();
  return (
    <div className={`bench-cover${phase === 'running' ? '' : ' bench-cover--shown'}`}>
      {phase === 'running' && <Running onStop={actions.leave} />}
      {phase === 'done' && report && <Result report={report} actions={actions} />}
      {phase === 'error' && (
        <section className="bench-result" role="alertdialog" aria-label={t('title')}>
          <p>{t('error')}</p>
          <div className="bench-actions">
            <button type="button" autoFocus onClick={actions.again}>{t('again')}</button>
            <button type="button" onClick={actions.leave}>{t('leave')}</button>
          </div>
        </section>
      )}
    </div>
  );
}
