/// <reference lib="webworker" />
/**
 * swLeague.ts — league submissions that found no network (#660 C), sent by the service worker's
 * background sync when there is one again, even with the game closed.
 *
 * The page's queue (systems/league/submitQueue.ts) stays the record of what was sent and how it
 * went. This is only a second messenger: a submission whose request failed on the network is kept
 * here and posted once the browser fires `sync`. Any answer ends it. The page asks for the receipt
 * on its next visit by sending again, which the service answers for a run it already has.
 *
 * Browsers without the Background Sync API replay when the worker next starts, which is about when
 * the page itself would.
 */
import { Queue } from 'workbox-background-sync';
import { registerRoute } from 'workbox-routing';
import { NetworkOnly } from 'workbox-strategies';
import { LEAGUE_FORGET_MESSAGE } from './swRoutes';

declare const self: ServiceWorkerGlobalScope;

/** The service takes no run older than this (docs/reference/LEAGUE_SERVICE.md). */
const RETENTION_MINUTES = 14 * 24 * 60;

/**
 * Post a kept submission as if it left now: the service reads the run's times as ages against
 * `sentAt`, so a body sent a day later with yesterday's would say the run was played today.
 */
export async function resend(kept: Request, now: number, post: typeof fetch): Promise<void> {
  const body = (await kept.clone().json()) as Record<string, unknown>;
  await post(kept.url, {
    method: 'POST',
    headers: kept.headers,
    body: JSON.stringify({ ...body, sentAt: now }),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
}

/** Which run a submission carries: a device plays one at a time, so its times name it. */
async function runOf(request: Request): Promise<string> {
  const { startedAt, finishedAt } = (await request.clone().json()) as { startedAt: number; finishedAt: number };
  return `${startedAt}-${finishedAt}`;
}

export function registerLeagueSync(leagueUrl: string): void {
  const queue = new Queue('watershed-league', {
    maxRetentionTime: RETENTION_MINUTES,
    onSync: async () => {
      let entry = await queue.shiftRequest();
      while (entry) {
        try {
          await resend(entry.request, Date.now(), (...args) => fetch(...args));
        } catch (error) {
          await queue.unshiftRequest(entry);
          throw error; // still no network: the browser fires `sync` again later
        }
        entry = await queue.shiftRequest();
      }
    },
  });
  const keep = {
    fetchDidFail: async ({ request }: { request: Request }) => {
      // The page tries again on every visit: one copy of a run is enough.
      const run = await runOf(request);
      if ((await queue.getAll()).some((entry) => (entry.metadata as { run?: string } | undefined)?.run === run)) return;
      await queue.pushRequest({ request, metadata: { run } });
    },
  };
  registerRoute(({ url }) => url.href === `${leagueUrl}/v1/submissions`, new NetworkOnly({ plugins: [keep] }), 'POST');

  self.addEventListener('message', (event) => {
    if ((event.data as { type?: unknown } | null)?.type !== LEAGUE_FORGET_MESSAGE) return;
    event.waitUntil(
      (async () => {
        while (await queue.shiftRequest()) {
          // Each shift drops one.
        }
      })(),
    );
  });
}
