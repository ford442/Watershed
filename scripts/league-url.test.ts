import { describe, expect, it } from 'vitest';
import { leagueBaseUrl } from './league-url.mjs';

describe('leagueBaseUrl (#660 C)', () => {
  it('is empty when the league is not configured', () => {
    expect(leagueBaseUrl(undefined)).toBe('');
    expect(leagueBaseUrl('  ')).toBe('');
  });

  it('keeps a base URL without its trailing slash', () => {
    expect(leagueBaseUrl('https://league.example.com/')).toBe('https://league.example.com');
    expect(leagueBaseUrl('https://example.com/watershed/league/')).toBe('https://example.com/watershed/league');
    expect(leagueBaseUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
  });

  it.each(['league.example.com', 'http://league.example.com', 'ftp://example.com', 'https://example.com/?a=1', 'https://user:pw@example.com'])(
    'refuses %s: the build fails, not every submission',
    (raw) => {
      expect(() => leagueBaseUrl(raw)).toThrow(/VITE_LEAGUE_URL/);
    },
  );
});
