/**
 * Options → General → Saved data: export and import the whole profile (#578 D.1).
 *
 * `.wsprofile` is read, validated and planned before anything is written; the plan (what an
 * import would replace, add and keep) is shown, and the write waits for the confirm button,
 * which is the only caller that passes `confirmed: true`. The codec, the validators and the
 * store half load on the first click, so Options does not carry them.
 */
import React, { useRef, useState } from 'react';
import { registerEnglish, type MessageKey } from '../../i18n/i18n';
import { history } from '../../i18n/en/lazy/history';
import { useT } from '../../i18n/useT';
import { formatNumber } from '../../i18n/format';
import { wallClockEpochMs } from '../../utils/wallClock';
import { readFileText } from '../../utils/readFileText';
import type { ImportMode, ProfilePlan, ProfileRead, ProfileSection } from '../../systems/profile/profile';

registerEnglish(history);

const PART_KEYS = {
  save: 'profile.part.save',
  settings: 'profile.part.settings',
  history: 'profile.part.history',
  userLevels: 'profile.part.userLevels',
  journey: 'profile.part.journey',
} as const satisfies Record<ProfileSection, MessageKey>;

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

type Pending = { read: ProfileRead; mode: ImportMode };

export const DataSection: React.FC = () => {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<'profile.error.malformed' | 'profile.error.version' | 'profile.error.write' | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [plan, setPlan] = useState<ProfilePlan | null>(null);
  const [busy, setBusy] = useState(false);

  const replan = async (read: ProfileRead, mode: ImportMode) => {
    const [{ planProfileImport }, { collectProfile }] = await Promise.all([
      import('../../systems/profile/profile'),
      import('../../systems/profile/profileStore'),
    ]);
    setPlan(planProfileImport(collectProfile(), read.contents, mode));
  };

  const doExport = async () => {
    setError(null);
    const [{ encodeProfile, profileFileName }, { collectProfile }] = await Promise.all([
      import('../../systems/profile/profile'),
      import('../../systems/profile/profileStore'),
    ]);
    const now = wallClockEpochMs();
    const name = profileFileName(now);
    download(name, encodeProfile(collectProfile(), now));
    setNotice(t('profile.exported', { name }));
  };

  const doPick = async (file: File | undefined) => {
    if (!file) return;
    setNotice(null);
    setError(null);
    try {
      const { readProfile } = await import('../../systems/profile/profile');
      const read = readProfile(await readFileText(file));
      const next: Pending = { read, mode: 'merge' };
      setPending(next);
      await replan(read, next.mode);
    } catch (err) {
      setPending(null);
      setPlan(null);
      setError(err instanceof Error && 'code' in err && err.code === 'version' ? 'profile.error.version' : 'profile.error.malformed');
    }
  };

  const setMode = (mode: ImportMode) => {
    if (!pending) return;
    setPending({ ...pending, mode });
    void replan(pending.read, mode);
  };

  const cancel = () => {
    setPending(null);
    setPlan(null);
  };

  const confirm = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const { writeImportedProfile } = await import('../../systems/profile/profileStore');
      await writeImportedProfile(pending.read.contents, pending.mode, true);
      setNotice(t('profile.restarting'));
      // The settings store, the stones ledger and the save's cache hold the old copy in memory.
      window.location.reload();
    } catch {
      setError('profile.error.write');
      setBusy(false);
    }
  };

  const summary = pending ? countsOf(pending.read) : null;

  return (
    <section className="settings-panel-section" aria-label={t('profile.section')}>
      <h3 className="settings-panel-section-title">{t('profile.section')}</h3>
      <p className="settings-panel-note">{t('profile.note')}</p>
      <div className="settings-panel-row">
        <button type="button" className="settings-panel-quality-btn" onClick={() => void doExport()}>
          {t('profile.export')}
        </button>
        <button type="button" className="settings-panel-quality-btn" onClick={() => fileRef.current?.click()}>
          {t('profile.import')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".wsprofile,application/json"
          hidden
          tabIndex={-1}
          onChange={(e) => {
            void doPick(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {notice && (
        <p className="settings-panel-note" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="settings-panel-note" role="alert">
          <span aria-hidden="true">⚠ </span>
          {t(error)}
        </p>
      )}
      {pending && plan && summary && (
        <div className="settings-panel-import" role="group" aria-label={t('profile.import')}>
          <p className="settings-panel-note">
            {t('profile.found', {
              pbs: formatNumber(summary.pbs),
              runs: formatNumber(summary.runs),
              rivers: formatNumber(summary.rivers),
            })}
          </p>
          <div className="settings-panel-row">
            <span className="settings-panel-label" id="profile-mode-label">
              {t('profile.mode')}
            </span>
            <div className="settings-panel-quality-buttons" role="radiogroup" aria-labelledby="profile-mode-label">
              {(['merge', 'replace'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={pending.mode === mode}
                  className={`settings-panel-quality-btn ${pending.mode === mode ? 'active' : ''}`}
                  onClick={() => setMode(mode)}
                >
                  {t(mode === 'merge' ? 'profile.mode.merge' : 'profile.mode.replace')}
                </button>
              ))}
            </div>
          </div>
          <p className="settings-panel-note">
            {t(pending.mode === 'merge' ? 'profile.mode.merge.hint' : 'profile.mode.replace.hint')}
          </p>
          <ul className="settings-panel-note profile-plan">
            {plan.sections.map((s) => (
              <li key={s.section}>
                <span aria-hidden="true">{s.effect === 'replace' && s.overwrites ? '⚠ ' : s.effect === 'keep' ? '= ' : '+ '}</span>
                {t(
                  s.effect === 'keep'
                    ? 'profile.plan.keep'
                    : s.effect === 'add'
                      ? 'profile.plan.add'
                      : s.overwrites
                        ? 'profile.plan.replace'
                        : 'profile.plan.replaceNew',
                  { part: t(PART_KEYS[s.section]) },
                )}
              </li>
            ))}
            {pending.read.problems.map((p) => (
              <li key={`problem-${p.section}`}>
                <span aria-hidden="true">✖ </span>
                {t('profile.skipped', { part: t(PART_KEYS[p.section]) })}
              </li>
            ))}
          </ul>
          {plan.noop ? (
            <p className="settings-panel-note">{t('profile.nothing')}</p>
          ) : (
            <p className="settings-panel-note">
              <span aria-hidden="true">⚠ </span>
              {t('profile.warn')}
            </p>
          )}
          <div className="settings-panel-row">
            <button type="button" className="settings-panel-quality-btn" disabled={busy || plan.noop} onClick={() => void confirm()}>
              {t('profile.confirm')}
            </button>
            <button type="button" className="settings-panel-quality-btn" disabled={busy} onClick={cancel}>
              {t('profile.cancel')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
};

/** The counts in a read profile, without importing profile.ts statically (it carries the codec). */
function countsOf(read: ProfileRead): { pbs: number; runs: number; rivers: number } {
  const c = read.contents;
  return {
    pbs: Object.values(c.save?.runs ?? {}).filter((r) => r.bestTimeMs !== undefined).length,
    runs: Object.values(c.history?.maps ?? {}).reduce((n, list) => n + list.length, 0),
    rivers: c.userLevels?.length ?? 0,
  };
}
