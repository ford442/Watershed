/**
 * ServiceWorkerToast — what the service worker has to tell the player (#597 E.2): a new
 * version is waiting (Reload / Later), or the first install finished and the game now
 * boots offline (OK). Part of the lazy registration chunk (platform/serviceWorker.ts),
 * which mounts it on the worker's first notice — in a root of its own, so the notice
 * never re-renders the game, and the boot path carries none of it.
 *
 * A dismissible card rather than an auto-hiding toast, like SafeGraphicsBadge: a notice
 * that disappears on a timer during a run is one nobody reads. Bottom-right, so it never
 * covers the safe-graphics badge (bottom-left). Reload drops the run in progress, so it
 * is the player's click, never automatic.
 */
import { createRoot } from 'react-dom/client';
import { platform } from '../i18n/en/lazy/platform';
import { registerEnglish } from '../i18n/i18n';
import { useT } from '../i18n/useT';
import { applySwUpdate, setSwStatus, useSwStatus } from '../platform/swStatus';

registerEnglish(platform);

export function ServiceWorkerToast() {
  const t = useT();
  const { needRefresh, offlineReady } = useSwStatus();
  if (!needRefresh && !offlineReady) return null;
  return (
    <section className="sw-toast" role="status" aria-live="polite" aria-label={t('platform.region')}>
      {needRefresh ? (
        <>
          <p className="sw-toast__text">{t('platform.update.ready')}</p>
          <div className="sw-toast__actions">
            <button
              type="button"
              className="sw-toast__button sw-toast__button--primary"
              aria-label={t('platform.update.reload.aria')}
              onClick={() => void applySwUpdate()}
            >
              {t('platform.update.reload')}
            </button>
            <button
              type="button"
              className="sw-toast__button"
              aria-label={t('platform.update.later.aria')}
              onClick={() => setSwStatus({ needRefresh: false })}
            >
              {t('platform.update.later')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="sw-toast__text">{t('platform.offline.ready')}</p>
          <div className="sw-toast__actions">
            <button
              type="button"
              className="sw-toast__button"
              aria-label={t('platform.offline.ok.aria')}
              onClick={() => setSwStatus({ offlineReady: false })}
            >
              {t('platform.offline.ok')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

// run-state: session — one toast root per page
let mounted = false;

/** Mount the toast (idempotent): a root of its own at the end of <body>. */
export function mountServiceWorkerToast(): void {
  if (mounted || typeof document === 'undefined') return;
  mounted = true;
  const host = document.createElement('div');
  host.id = 'sw-toast-root';
  document.body.appendChild(host);
  createRoot(host).render(<ServiceWorkerToast />);
}
