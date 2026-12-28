/**
 * league-url.mjs — the Ghost League service's base URL, as a build takes it (#660 C).
 *
 * `VITE_LEAGUE_URL`, from the environment or a `.env` file. Unset (or empty) is `''`, and a build
 * made with `''` carries none of the league's code: src/config/league.ts holds the constant, and
 * every league branch hangs off it (docs/reference/LEAGUE_SERVICE.md, "Turning it on").
 *
 * Anything else has to be a base URL a page can call: https, or http on this machine (a local
 * service, the CI job). A typo fails the build here rather than every submission later.
 */
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** @param {string | undefined} raw @returns {string} the URL without a trailing slash, or '' */
export function leagueBaseUrl(raw) {
  const text = (raw ?? '').trim();
  if (text === '') return '';
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`VITE_LEAGUE_URL is not a URL: ${text}`);
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL.has(url.hostname));
  if (!secure) throw new Error(`VITE_LEAGUE_URL must be https (http only on localhost): ${text}`);
  if (url.search || url.hash || url.username || url.password) throw new Error(`VITE_LEAGUE_URL must be a plain base URL: ${text}`);
  return (url.origin + url.pathname).replace(/\/+$/, '');
}
