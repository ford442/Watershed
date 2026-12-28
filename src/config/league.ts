/**
 * league.ts — the Ghost League service this build talks to (#660 C), or `''`: no league.
 *
 * vite.config.ts replaces `import.meta.env.VITE_LEAGUE_URL` with a string literal
 * (scripts/league-url.mjs), so `LEAGUE_URL !== ''` is decided at build time and Rollup drops what
 * hangs off it, dynamic imports included. Write league branches on this constant, not on a
 * function's answer, or their chunks stay in a build that has no league.
 */
export const LEAGUE_URL: string = import.meta.env.VITE_LEAGUE_URL;
