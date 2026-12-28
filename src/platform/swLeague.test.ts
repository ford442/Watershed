import { describe, expect, it, vi } from 'vitest';

vi.mock('workbox-background-sync', () => ({ Queue: class {} }));
vi.mock('workbox-routing', () => ({ registerRoute: () => {} }));
vi.mock('workbox-strategies', () => ({ NetworkOnly: class {} }));

import { resend } from './swLeague';

describe('a submission the service worker kept', () => {
  it('goes out as if it left now, so the times in it keep their ages', async () => {
    const post = vi.fn(async (_url: unknown, _init?: RequestInit) => new Response());
    const kept = new Request('https://league.test/v1/submissions', {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ startedAt: 1, finishedAt: 2, sentAt: 3, run: { v: 1 }, river: null }),
    });
    await resend(kept, 900, post as unknown as typeof fetch);
    const [url, init] = post.mock.calls[0]!;
    expect(url).toBe('https://league.test/v1/submissions');
    expect(JSON.parse(init!.body as string)).toEqual({ startedAt: 1, finishedAt: 2, sentAt: 900, run: { v: 1 }, river: null });
    expect(new Headers(init!.headers).get('authorization')).toBe('Bearer k');
    expect(init!.credentials).toBe('omit');
  });
});
