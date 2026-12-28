#!/usr/bin/env node
/**
 * Three-way deploy verifier: local build/ vs deploy.py zip vs LIVE DIRECTORY URL.
 *
 * The load-bearing fetch is the directory URL (…/watershed/), NOT index.html.
 * Fetching index.html is what hid the UTF-16 DirectoryIndex shadow for a month.
 * Both are fetched and decoded the way a browser does (BOM, then Content-Type
 * charset, then <meta charset>): a UTF-8 body under `charset=utf-16` is a blank
 * page in Chrome, and a BOM-only sniff cannot see that (#461). A headless render
 * check then confirms the directory URL loads scripts and has the game title.
 *
 * Usage:
 *   node verification/verify_deploy.mjs
 *   node verification/verify_deploy.mjs --url http://127.0.0.1:4179/
 *   node verification/verify_deploy.mjs --skip-render   # no Chrome available
 *   node verification/verify_deploy.mjs --preview-url http://127.0.0.1:4173/   # + preview/live isolation parity
 *   pnpm verify:deploy
 *
 * Preview parity (#502 E): `vite preview` is where visual smoke runs, so it
 * must look like production. vite.config.ts is checked statically for a
 * preview block that sets COOP/COEP on every run; with --preview-url the live
 * and preview directory URLs must also send the same isolation headers.
 *
 * The installable, offline shell (#597 E.2): index.html links the web manifest; the
 * live manifest is the build's, its start_url and scope are the directory, its
 * icons are served; sw.js is the build's and so is every file it precaches (a stale
 * one would be cached under the new revision until the next deploy); both revalidate.
 * The render check then registers sw.js in headless Chrome: it must install (every
 * precached URL answered), and its scope must be the directory URL.
 *
 * The Ghost League (#660 D): a build made with VITE_LEAGUE_URL needs its service, which is deployed
 * apart from it (docs/reference/LEAGUE_SERVICE.md). `/healthz` must answer ok to this page's origin,
 * with a build that can verify what this page plays. VITE_LEAGUE_URL is read as the build read it
 * (the environment, then .env files); unset, there is nothing to check.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { leagueBaseUrl } from '../scripts/league-url.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_LIVE = 'https://test.1ink.us/watershed/';

function parseArgs(argv) {
  const out = {
    url: DEFAULT_LIVE,
    buildDir: path.join(REPO_ROOT, 'build'),
    skipZip: false,
    skipRender: false,
    previewUrl: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i];
    else if (a === '--build-dir') out.buildDir = path.resolve(argv[++i]);
    else if (a === '--skip-zip') out.skipZip = true;
    else if (a === '--skip-render') out.skipRender = true;
    else if (a === '--preview-url') out.previewUrl = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: node verification/verify_deploy.mjs [--url <directory-url>] [--build-dir build] [--skip-zip] [--skip-render] [--preview-url <vite-preview-url>]',
      );
      process.exit(0);
    }
  }
  if (!out.url.endsWith('/')) out.url += '/';
  return out;
}

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** The runtime's provenance stamp for an emcc pair — sha256(glue || wasm)[0:16],
 *  the same value emscripten/build.sh writes to wasmArtifactStamp.ts and
 *  WatershedWasm.ts recomputes in the browser. */
export function nativePairStamp(glueBuf, wasmBuf) {
  return createHash('sha256').update(glueBuf).update(wasmBuf).digest('hex').slice(0, 16);
}

/** True when a served JS bundle embeds `stamp` as a string literal, i.e. it was
 *  compiled against that exact glue/wasm pair. */
export function bundleDeclaresStamp(text, stamp) {
  return text.includes(`"${stamp}"`) || text.includes(`'${stamp}'`) || text.includes(`\`${stamp}\``);
}

/** `Content-Type` → `{ essence, charset }`. First `charset` parameter wins, as in the MIME sniffing spec. */
export function parseContentType(value) {
  const [essence = '', ...params] = String(value ?? '').split(';');
  let charset = null;
  for (const param of params) {
    const m = param.trim().match(/^charset\s*=\s*(?:"([^"]*)"|(.*))$/i);
    if (m && charset === null) charset = (m[1] ?? m[2]).trim();
  }
  return { essence: essence.trim().toLowerCase(), charset };
}

/** Charset label → canonical WHATWG encoding name (`utf-16` → `utf-16le`), or null if a browser would ignore it. */
export function resolveCharsetLabel(label) {
  if (!label) return null;
  try {
    return new TextDecoder(String(label).trim()).encoding;
  } catch {
    return null;
  }
}

/** HTML prescan: the first 1024 bytes, `<meta charset=…>` or `<meta http-equiv content="…; charset=…">`. */
function sniffMetaCharset(buf) {
  const head = buf.subarray(0, 1024).toString('latin1');
  const m = head.match(/<meta[^>]+?charset\s*=\s*["']?\s*([^\s"'>;/]+)/i);
  return m ? m[1] : null;
}

/**
 * Decode an HTML response the way a browser does: BOM, then the transport
 * (`Content-Type`) charset, then `<meta charset>`, then the windows-1252 default.
 *
 * Returns `{ encoding, source, transportCharset, text, problems, ok }`. `ok` means the
 * document is UTF-8 HTML *and* is labelled consistently; a UTF-8 BOM under a
 * `charset=utf-16` label still decodes (the BOM wins) but keeps its label problem,
 * so the verifier stays red until the label is fixed.
 */
export function decodeHtml(buf, contentType = '') {
  const { charset: transportCharset } = parseContentType(contentType);
  const transport = resolveCharsetLabel(transportCharset);

  let encoding;
  let source;
  let body = buf;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    encoding = 'utf-8';
    source = 'bom';
    body = buf.subarray(3);
  } else if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    encoding = 'utf-16le';
    source = 'bom';
    body = buf.subarray(2);
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    encoding = 'utf-16be';
    source = 'bom';
    body = buf.subarray(2);
  } else if (transport) {
    encoding = transport;
    source = 'transport';
  } else {
    const meta = resolveCharsetLabel(sniffMetaCharset(buf));
    if (meta) {
      // A UTF-16 <meta> on bytes that are ASCII-compatible is read as UTF-8 (HTML spec).
      encoding = meta === 'utf-16le' || meta === 'utf-16be' ? 'utf-8' : meta;
      source = 'meta';
    } else {
      encoding = 'windows-1252';
      source = 'default';
    }
  }

  const text = new TextDecoder(encoding, { ignoreBOM: true }).decode(body);

  const problems = [];
  if (transportCharset && transport && transport !== 'utf-8') {
    problems.push(
      `Content-Type says charset=${transportCharset} (${transport}), not UTF-8` +
        (transport.startsWith('utf-16') ? ' — the UTF-16 label is what blanked the page' : ''),
    );
  }
  if (encoding !== 'utf-8') {
    problems.push(`a browser decodes this document as ${encoding} (from ${source}), not UTF-8`);
  }
  if (!/^\s*<!doctype\s+html/i.test(text)) {
    problems.push(`decoded text is not an HTML document (starts ${JSON.stringify(text.slice(0, 16))})`);
  }
  return { encoding, source, transportCharset, text, problems, ok: problems.length === 0 };
}

export function parseTitle(html) {
  const m = html.match(/<title>([^<]*)<\/title>/i);
  return m ? m[1].trim() : null;
}

/**
 * Both documents a visitor can reach — the directory URL and index.html — must decode
 * as UTF-8 and be the build's index.html. `dir` / `index` are `{ buf, contentType }`.
 */
export function checkDirectoryDocuments({ dir, index, builtIndexText }) {
  const failures = [];
  const notes = [];
  const decoded = {};
  for (const [name, res] of [['directory URL', dir], ['index.html', index]]) {
    const dec = decodeHtml(res.buf, res.contentType);
    decoded[name] = dec;
    for (const problem of dec.problems) failures.push(`${name}: ${problem}`);
    if (!dec.transportCharset) notes.push(`${name}: no transport charset (meta charset decides)`);
    if (dec.ok && builtIndexText != null && dec.text !== builtIndexText) {
      failures.push(
        `${name}: decoded document is not build/index.html (${dec.text.length} chars vs ${builtIndexText.length})`,
      );
    }
  }
  if (decoded['directory URL'].text !== decoded['index.html'].text) {
    failures.push(
      'directory URL and index.html decode to different documents — a browser at the directory URL is not loading index.html',
    );
  }
  return { failures, notes, directory: decoded['directory URL'], index: decoded['index.html'] };
}

/** The web build is single-threaded (#454): no response may demand cross-origin isolation. */
export function checkIsolationHeaders(name, { coep, coop }) {
  const failures = [];
  const notes = [];
  if (coep) {
    failures.push(`${name}: sends Cross-Origin-Embedder-Policy: ${coep} — the single-threaded web build must not require it`);
  }
  if (coop) notes.push(`${name}: sends Cross-Origin-Opener-Policy: ${coop} (not needed by the web build)`);
  return { failures, notes };
}

/**
 * Preview and live must agree on cross-origin isolation (#502 E): visual
 * smoke runs on `vite preview`, so an isolated preview tests a page players
 * never get. Inputs are fetchBuf results (or any `{ coep, coop }`).
 */
export function checkIsolationParity(preview, live) {
  const failures = [];
  for (const [header, key] of [['Cross-Origin-Embedder-Policy', 'coep'], ['Cross-Origin-Opener-Policy', 'coop']]) {
    const a = preview[key] ?? null;
    const b = live[key] ?? null;
    if (a !== b) {
      failures.push(`isolation parity: vite preview sends ${header}: ${a ?? '(none)'} but live sends ${b ?? '(none)'}`);
    }
  }
  return failures;
}

/** vite.config.ts must not give `preview` COOP/COEP headers (it used to, for "dev parity"). */
export function checkPreviewConfig(viteConfigText) {
  const block = /\bpreview\s*:\s*\{([\s\S]*?)\n\s{2}\}/.exec(viteConfigText)?.[1] ?? '';
  return /Cross-Origin-(?:Opener|Embedder)-Policy/.test(block)
    ? ['vite.config.ts: `preview` sends COOP/COEP; production does not, so visual smoke would run isolated']
    : [];
}

/** `.htaccess` invariants: directory index, UTF-8 charset, and nothing that *sets* COOP/COEP. */
export function checkHtaccess(text) {
  const failures = [];
  const active = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  if (!active.some((l) => /^DirectoryIndex\s+index\.html$/i.test(l))) {
    failures.push('.htaccess lacks "DirectoryIndex index.html"');
  }
  if (!active.some((l) => /^AddDefaultCharset\s+UTF-8$/i.test(l))) {
    failures.push('.htaccess lacks "AddDefaultCharset UTF-8"');
  }
  const addCharset = active
    .map((l) => l.match(/^AddCharset\s+UTF-8\s+(.+)$/i))
    .filter(Boolean)
    .flatMap((m) => m[1].split(/\s+/).map((ext) => ext.toLowerCase()));
  for (const ext of ['.html', '.js', '.wasm']) {
    if (!addCharset.includes(ext)) failures.push(`.htaccess lacks "AddCharset UTF-8 ${ext}"`);
  }
  if (!active.some((l) => /^AddType\s+application\/manifest\+json\s+(?:\S+\s+)*\.webmanifest\b/i.test(l))) {
    failures.push('.htaccess lacks "AddType application/manifest+json .webmanifest" (#597 E.2)');
  }
  const isolation = /^Header(?:\s+(?:always|onsuccess|early))?\s+(?:set|add|append|merge|edit\*?|echo)\s+Cross-Origin-(?:Opener|Embedder)-Policy\b/i;
  for (const line of active.filter((l) => isolation.test(l))) {
    failures.push(`.htaccess sets cross-origin isolation (${line}); the web build must not require COOP/COEP`);
  }
  return failures;
}

/** True for a local preview/dev server: it serves hashed assets with whatever
 *  headers Vite chose, not the ones public/.htaccess ships, so cache-policy
 *  assertions are skipped there (they are about the deployed directory). */
export function isLocalUrl(url) {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

/** Rollup's 8-char content hash before the extension (#485 D). Same expression as
 *  the FilesMatch in public/.htaccess. */
export const HASHED_ASSET_RE = /-[A-Za-z0-9_-]{8}\.(js|css|wasm)$/;
/** The emcc pair under its artifact stamp (`withArtifactStamp`): content-derived, so immutable like a hash. */
export const STAMPED_NATIVE_RE = /(^|\/)watershed_native\.(js|wasm)\?(.*&)?v=[0-9a-f]{16}(&|$)/;
/** Names that keep their name when their bytes change: must be revalidated. */
export const REVALIDATED_RE = /^(index\.html|BUILD_ID|watershed_native\..*|sw\.js|manifest\.webmanifest)$/;

function cacheDirectives(value) {
  const out = new Map();
  for (const part of String(value ?? '').split(',')) {
    const [k, v] = part.trim().toLowerCase().split('=');
    if (k) out.set(k, v ?? true);
  }
  return out;
}

/** `kind`: 'immutable' (hashed asset: max-age >= 1 year + immutable) or
 *  'revalidate' (unhashed: no-cache / no-store / max-age=0). */
export function checkCacheControl(name, value, kind) {
  const d = cacheDirectives(value);
  if (kind === 'immutable') {
    const maxAge = Number(d.get('max-age'));
    if (!(maxAge >= 31536000) || !d.has('immutable')) {
      return [`${name}: Cache-Control ${JSON.stringify(value ?? null)} — a content-hashed asset must be "public, max-age=31536000, immutable"`];
    }
    return [];
  }
  const revalidates = d.has('no-cache') || d.has('no-store') || Number(d.get('max-age')) === 0;
  if (!revalidates) {
    return [`${name}: Cache-Control ${JSON.stringify(value ?? null)} — an unhashed file must be "no-cache" or a deploy would be invisible`];
  }
  return [];
}

/** The shipped .htaccess must carry both cache rules (static twin of the live-header check). */
export function checkHtaccessCachePolicy(text) {
  const failures = [];
  const active = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!active.some((l) => /^Header\s+set\s+Cache-Control\s+"public,\s*max-age=31536000,\s*immutable"$/i.test(l))) {
    failures.push('.htaccess lacks the immutable Cache-Control rule for hashed assets');
  }
  if (!active.some((l) => /^Header\s+set\s+Cache-Control\s+"no-cache"$/i.test(l))) {
    failures.push('.htaccess lacks the no-cache Cache-Control rule for index.html / BUILD_ID / watershed_native.*');
  }
  if (!active.some((l) => /^<FilesMatch\s+".*\(js\|css\|wasm\)\$"\s*>$/i.test(l))) {
    failures.push('.htaccess has no FilesMatch for hashed (js|css|wasm) assets');
  }
  if (!active.some((l) => /^<If\s+".*watershed_native.*QUERY_STRING.*v=.*"\s*>$/i.test(l))) {
    failures.push('.htaccess has no <If> giving the stamped watershed_native.*?v= form the immutable policy');
  }
  // #597 E.2: the worker and the manifest keep their names across deploys.
  const noCacheNames = active.filter((l) => /^<FilesMatch\s+"\^\(.*index\\\.html/i.test(l)).join(' ');
  for (const name of ['sw\\.js', 'manifest\\.webmanifest']) {
    if (!noCacheNames.includes(name)) {
      failures.push(`.htaccess: the no-cache FilesMatch does not name ${name.replace('\\', '')} (a cached worker delays every update)`);
    }
  }
  return failures;
}

/** The `<link rel="manifest">` href index.html carries, or null. */
export function parseManifestLink(html) {
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    if (/\brel=["']manifest["']/i.test(m[0])) return /\bhref=["']([^"']+)["']/i.exec(m[0])?.[1] ?? null;
  }
  return null;
}

/**
 * The web manifest's install contract (#597 E.2): a name, start_url and scope that
 * resolve to the game's directory, an app display mode, 192 and 512 PNG icons, every
 * icon a file `hasFile(rel)` knows. `manifestUrl` is where it was fetched from;
 * `dirUrl` the directory URL.
 */
export function checkWebManifest(manifest, { manifestUrl, dirUrl, hasFile }) {
  const failures = [];
  if (!manifest || typeof manifest !== 'object') return ['manifest: not a JSON object'];
  if (!manifest.name && !manifest.short_name) failures.push('manifest: no name / short_name');
  for (const key of ['start_url', 'scope']) {
    if (typeof manifest[key] !== 'string') {
      failures.push(`manifest: no ${key}`);
      continue;
    }
    const resolved = new URL(manifest[key], manifestUrl);
    resolved.search = '';
    if (resolved.href !== dirUrl) failures.push(`manifest: ${key} resolves to ${resolved.href}, not the directory ${dirUrl}`);
  }
  if (!['fullscreen', 'standalone', 'minimal-ui'].includes(manifest.display)) {
    failures.push(`manifest: display ${JSON.stringify(manifest.display)} is not an app display mode`);
  }
  if (manifest.prefer_related_applications === true) failures.push('manifest: prefer_related_applications blocks install');
  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  const anyPurpose = (icon) => !icon.purpose || String(icon.purpose).split(/\s+/).includes('any');
  for (const size of ['192x192', '512x512']) {
    if (!icons.some((icon) => anyPurpose(icon) && String(icon.sizes).split(/\s+/).includes(size) && /png/.test(icon.type ?? icon.src))) {
      failures.push(`manifest: no ${size} PNG icon for purpose "any"`);
    }
  }
  for (const icon of icons) {
    const href = new URL(icon.src, manifestUrl).href;
    const rel = href.startsWith(dirUrl) ? href.slice(dirUrl.length) : null;
    if (!rel || !hasFile(rel)) failures.push(`manifest: icon ${icon.src} is not a file of the build`);
  }
  return failures;
}

/** The URLs build/sw.js precaches (workbox's injected `{"revision":…,"url":"…"}` list). */
export function parsePrecacheUrls(swText) {
  return [...swText.matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]);
}

/**
 * What the league's `/healthz` said to a page at `origin`, whose build is `here` ({ wasm, sim }).
 * `reply` is { status, allowOrigin, health }: the HTTP status, the CORS header, the parsed body.
 */
export function checkLeagueHealth({ status, allowOrigin, health }, { origin, here }) {
  const failures = [];
  if (status !== 200 || health?.ok !== true) {
    failures.push(`league: /healthz HTTP ${status}, state ${JSON.stringify(health?.state ?? null)}`);
  }
  if (allowOrigin !== origin) {
    failures.push(`league: a page at ${origin} may not call it (LEAGUE_ORIGINS; Access-Control-Allow-Origin is ${JSON.stringify(allowOrigin)})`);
  }
  const builds = Array.isArray(health?.builds) ? health.builds : [];
  if (!builds.some((b) => b.wasm === here.wasm && b.sim === here.sim)) {
    failures.push(
      `league: no build verifies this page's runs (wasm ${here.wasm}, sim ${here.sim}; it has ` +
        `${builds.map((b) => `${b.key}: ${b.wasm} / ${b.sim}`).join(', ') || 'none'}): deploy the service of this commit`,
    );
  }
  return failures;
}

/** `/healthz` as a page at `origin` would read it. */
async function fetchLeagueHealth(base, origin) {
  const res = await fetch(`${base}/healthz`, { headers: { origin }, signal: AbortSignal.timeout(20_000) });
  return {
    status: res.status,
    allowOrigin: res.headers.get('access-control-allow-origin'),
    health: await res.json().catch(() => null),
  };
}

function resolveChrome(puppeteer) {
  for (const candidate of [process.env.PUPPETEER_EXECUTABLE_PATH, process.env.CHROME_PATH]) {
    if (candidate) return candidate;
  }
  try {
    const bundled = puppeteer.executablePath();
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch {
    /* no puppeteer-managed browser */
  }
  return fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
}

/**
 * Load the directory URL in headless Chrome. Reads the DOM only (no WebGL), so it needs
 * a browser but no GPU. A launch failure is a failure, not a silent skip (`--skip-render`).
 */
export async function renderCheck(url, expectedTitle, { serviceWorker = false } = {}) {
  const failures = [];
  let puppeteer;
  try {
    puppeteer = (await import('puppeteer')).default;
  } catch (err) {
    return { failures: [`render check: cannot load puppeteer (${err instanceof Error ? err.message : err})`], info: null };
  }
  let browser;
  try {
    browser = await puppeteer.launch({
      headless: true,
      executablePath: resolveChrome(puppeteer),
      args: ['--no-sandbox', '--disable-gpu'],
    });
    const page = await browser.newPage();
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const info = await page.evaluate(() => ({
      characterSet: document.characterSet,
      title: document.title,
      scripts: document.scripts.length,
    }));
    info.status = response ? response.status() : null;
    info.coep = response ? response.headers()['cross-origin-embedder-policy'] || null : null;
    if (info.characterSet !== 'UTF-8') failures.push(`render: document.characterSet is ${info.characterSet}, not UTF-8`);
    if (info.scripts === 0) failures.push('render: document.scripts.length is 0 — the page loads no scripts');
    if (!info.title) failures.push('render: document.title is empty');
    else if (expectedTitle && info.title !== expectedTitle) {
      failures.push(`render: document.title is ${JSON.stringify(info.title)}, expected ${JSON.stringify(expectedTitle)}`);
    }
    if (info.coep) failures.push(`render: response carries Cross-Origin-Embedder-Policy: ${info.coep}`);
    if (serviceWorker) {
      // #597 E.2. A headless page never registers on its own (webdriver; swPolicy.ts),
      // so register the built worker directly: installing fetches every precached URL.
      const dirUrl = new URL('./', url).href;
      info.sw = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.register('./sw.js');
        const worker = reg.installing ?? reg.waiting ?? reg.active;
        const state = await new Promise((resolve) => {
          if (!worker) return resolve('none');
          if (worker.state === 'activated' || worker.state === 'redundant') return resolve(worker.state);
          const timer = setTimeout(() => resolve(`timeout (${worker.state})`), 90_000);
          worker.addEventListener('statechange', () => {
            if (worker.state === 'activated' || worker.state === 'redundant') {
              clearTimeout(timer);
              resolve(worker.state);
            }
          });
        });
        await reg.unregister();
        return { scope: reg.scope, state };
      });
      if (info.sw.scope !== dirUrl) failures.push(`service worker: scope ${info.sw.scope}, expected the directory ${dirUrl}`);
      if (info.sw.state !== 'activated') {
        failures.push(
          `service worker: install ended ${info.sw.state}` +
            (info.sw.state === 'redundant' ? ' — a precached URL failed to fetch, so the game cannot boot offline' : ''),
        );
      }
    }
    return { failures, info };
  } catch (err) {
    return { failures: [`render check could not run: ${err instanceof Error ? err.message : err}`], info: null };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

export function parseBuildIdMeta(html) {
  const m = html.match(/<meta\s+name=["']build-id["']\s+content=["']([^"']+)["']\s*\/?>/i)
    || html.match(/<meta\s+content=["']([^"']+)["']\s+name=["']build-id["']\s*\/?>/i);
  return m ? m[1] : null;
}

export function parseAssetRefs(html) {
  const refs = [];
  const re = /(?:src|href)=["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const ref = m[1];
    if (ref.startsWith('data:') || ref.startsWith('mailto:') || ref.startsWith('#')) continue;
    refs.push(ref);
  }
  return refs;
}

export function parseEntryScript(html) {
  const m = html.match(/<script[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/i)
    || html.match(/<script[^>]*src=["']([^"']+)["'][^>]*type=["']module["']/i);
  return m ? m[1] : null;
}

function walkBuild(dir) {
  const files = new Map();
  function rec(current) {
    for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === '__pycache__') continue;
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) rec(full);
      else {
        const rel = path.relative(dir, full).replaceAll('\\', '/');
        const buf = fs.readFileSync(full);
        files.set(rel, { size: buf.length, sha256: sha256(buf) });
      }
    }
  }
  rec(dir);
  return files;
}

function joinUrl(base, rel) {
  return new URL(rel, base).href;
}

async function fetchBuf(url) {
  const res = await fetch(url, {
    headers: { 'Accept-Encoding': 'identity' },
    redirect: 'follow',
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const enc = (res.headers.get('content-encoding') || 'identity').toLowerCase();
  const cl = res.headers.get('content-length');
  const headerSize = cl != null && cl !== '' && (enc === 'identity' || enc === '')
    ? Number(cl)
    : null;
  return {
    ok: res.ok,
    status: res.status,
    buf,
    headerSize,
    url: res.url,
    contentType: res.headers.get('content-type') || '',
    coep: res.headers.get('cross-origin-embedder-policy'),
    coop: res.headers.get('cross-origin-opener-policy'),
    cacheControl: res.headers.get('cache-control'),
  };
}

function loadZipManifest() {
  const result = spawnSync('python3', ['deploy.py', '--manifest'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    return { ok: false, files: new Map(), error: result.stderr || `exit ${result.status}` };
  }
  const files = new Map();
  for (const line of result.stdout.split('\n')) {
    const tab = line.lastIndexOf('\t');
    if (tab < 0) continue;
    const rel = line.slice(0, tab).replace(/^\.\//, '');
    const size = Number(line.slice(tab + 1));
    if (rel && Number.isFinite(size)) files.set(rel, size);
  }
  return { ok: true, files, error: null };
}

function fail(failures, message) {
  failures.push(message);
  console.error(`FAIL  ${message}`);
}

function ok(message) {
  console.log(`ok    ${message}`);
}

function note(message) {
  console.log(`note  ${message}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const failures = [];

  if (!fs.existsSync(args.buildDir)) {
    fail(failures, `build dir missing: ${args.buildDir}`);
    console.log('VERDICT: NOT LIVE');
    process.exit(1);
  }

  const built = walkBuild(args.buildDir);
  console.log(`build/  ${built.size} files`);

  let zipped = { ok: false, files: new Map(), error: 'skipped' };
  if (!args.skipZip) {
    zipped = loadZipManifest();
    if (!zipped.ok) fail(failures, `deploy.py --manifest failed: ${zipped.error}`);
    else ok(`zip manifest ${zipped.files.size} members`);
  }

  const htaccessPath = path.join(args.buildDir, '.htaccess');
  if (!fs.existsSync(htaccessPath)) {
    fail(failures, 'build/.htaccess missing (public/.htaccess owns DirectoryIndex, the UTF-8 charset and no COOP/COEP)');
  } else {
    const htaccessFailures = checkHtaccess(fs.readFileSync(htaccessPath, 'utf8'));
    for (const f of htaccessFailures) fail(failures, f);
    if (!htaccessFailures.length) ok('build/.htaccess: DirectoryIndex, UTF-8 charset, no COOP/COEP');
    const cacheRuleFailures = checkHtaccessCachePolicy(fs.readFileSync(htaccessPath, 'utf8'));
    for (const f of cacheRuleFailures) fail(failures, f);
    if (!cacheRuleFailures.length) ok('build/.htaccess: immutable rule for hashed assets, no-cache rule for the rest');
  }

  const builtIndexPath = path.join(args.buildDir, 'index.html');
  const builtIndexText = fs.existsSync(builtIndexPath)
    ? decodeHtml(fs.readFileSync(builtIndexPath), 'text/html; charset=utf-8').text
    : null;
  if (builtIndexText == null) fail(failures, 'build/index.html missing — cannot compare the live documents');

  const indexUrl = joinUrl(args.url, 'index.html');
  console.log(`\nFetching DIRECTORY URL  ${args.url}`);
  console.log('(not just index.html — that fetch is what hid the UTF-16 shadow)');
  console.log(`Fetching               ${indexUrl}`);
  let dir;
  let indexDoc;
  try {
    dir = await fetchBuf(args.url);
    indexDoc = await fetchBuf(indexUrl);
  } catch (err) {
    fail(failures, `directory URL / index.html fetch threw: ${err instanceof Error ? err.message : err}`);
    console.log('VERDICT: NOT LIVE');
    process.exit(1);
  }
  if (!dir.ok) fail(failures, `directory URL HTTP ${dir.status}`);
  if (!indexDoc.ok) fail(failures, `index.html HTTP ${indexDoc.status}`);

  for (const [name, res] of [['directory URL', dir], ['index.html', indexDoc]]) {
    console.log(`${name}  content-type=${JSON.stringify(res.contentType)} bytes=${res.buf.length} headerSize=${res.headerSize ?? 'n/a'}`);
  }

  const docs = checkDirectoryDocuments({ dir, index: indexDoc, builtIndexText });
  for (const f of docs.failures) fail(failures, f);
  for (const n of docs.notes) note(n);
  if (!docs.failures.length) {
    ok(`directory URL and index.html are the same UTF-8 document as build/index.html (${docs.directory.source})`);
  }
  for (const [name, res] of [['directory URL', dir], ['index.html', indexDoc]]) {
    const iso = checkIsolationHeaders(name, res);
    for (const f of iso.failures) fail(failures, f);
    for (const n of iso.notes) note(n);
  }

  const viteConfigPath = path.join(REPO_ROOT, 'vite.config.ts');
  if (fs.existsSync(viteConfigPath)) {
    const previewFailures = checkPreviewConfig(fs.readFileSync(viteConfigPath, 'utf8'));
    for (const f of previewFailures) fail(failures, f);
    if (!previewFailures.length) ok('vite.config.ts: preview sends no COOP/COEP (same as production)');
  }
  if (args.previewUrl) {
    const previewUrl = args.previewUrl.endsWith('/') ? args.previewUrl : `${args.previewUrl}/`;
    try {
      const preview = await fetchBuf(previewUrl);
      const parity = checkIsolationParity(preview, dir);
      for (const f of parity) fail(failures, f);
      if (!parity.length) ok(`isolation parity: ${previewUrl} and ${args.url} send the same COOP/COEP`);
    } catch (err) {
      fail(failures, `preview fetch threw: ${err instanceof Error ? err.message : err}`);
    }
  }

  const checkCache = !isLocalUrl(args.url);
  if (!checkCache) {
    note('cache-policy headers not asserted: local URL (vite preview does not run public/.htaccess)');
  } else {
    for (const [name, res] of [['directory URL', dir], ['index.html', indexDoc]]) {
      const cacheFailures = checkCacheControl(name, res.cacheControl, 'revalidate');
      for (const f of cacheFailures) fail(failures, f);
      if (!cacheFailures.length) ok(`${name}: Cache-Control ${JSON.stringify(res.cacheControl)}`);
    }
    try {
      const buildIdRes = await fetchBuf(joinUrl(args.url, 'BUILD_ID'));
      const cacheFailures = buildIdRes.ok
        ? checkCacheControl('BUILD_ID', buildIdRes.cacheControl, 'revalidate')
        : [`BUILD_ID HTTP ${buildIdRes.status}`];
      for (const f of cacheFailures) fail(failures, f);
      if (!cacheFailures.length) ok(`BUILD_ID: Cache-Control ${JSON.stringify(buildIdRes.cacheControl)}`);
    } catch (err) {
      fail(failures, `BUILD_ID fetch threw: ${err instanceof Error ? err.message : err}`);
    }
  }

  // Everything below reads the directory URL's own document, decoded as a browser would.
  const htmlDec = docs.directory;

  // #597 E.2: the web manifest and the service worker, live vs build/.
  const dirUrl = new URL('./', args.url).href;
  const manifestHref = parseManifestLink(htmlDec.text);
  if (!manifestHref) {
    fail(failures, 'directory URL names no <link rel="manifest"> (not installable)');
  } else {
    const manifestUrl = joinUrl(args.url, manifestHref);
    try {
      const res = await fetchBuf(manifestUrl);
      if (!res.ok) fail(failures, `manifest HTTP ${res.status}: ${manifestHref}`);
      else {
        // The type comes from .htaccess's AddType, which a local static server does not run.
        if (checkCache && !/^application\/(manifest\+)?json\b/i.test(res.contentType)) {
          fail(failures, `manifest: Content-Type ${JSON.stringify(res.contentType)}, expected application/manifest+json`);
        }
        if (checkCache) {
          for (const f of checkCacheControl('manifest.webmanifest', res.cacheControl, 'revalidate')) fail(failures, f);
        }
        let manifest = null;
        try {
          manifest = JSON.parse(res.buf.toString('utf8'));
        } catch (err) {
          fail(failures, `manifest is not JSON: ${err instanceof Error ? err.message : err}`);
        }
        if (manifest) {
          const manifestFailures = checkWebManifest(manifest, { manifestUrl, dirUrl, hasFile: (rel) => built.has(rel) });
          for (const f of manifestFailures) fail(failures, f);
          if (!manifestFailures.length) ok(`manifest: start_url / scope are the directory, ${manifest.icons.length} icons in build/`);
          for (const icon of manifest.icons ?? []) {
            const iconRes = await fetchBuf(new URL(icon.src, manifestUrl).href).catch(() => null);
            if (!iconRes?.ok) fail(failures, `manifest icon not served: ${icon.src} (HTTP ${iconRes?.status ?? 'error'})`);
          }
        }
      }
    } catch (err) {
      fail(failures, `manifest fetch threw: ${err instanceof Error ? err.message : err}`);
    }
  }
  const swLocal = built.get('sw.js');
  if (!swLocal) {
    fail(failures, 'build/sw.js missing (vite-plugin-pwa) — the game cannot boot offline');
  } else {
    try {
      const sw = await fetchBuf(joinUrl(args.url, 'sw.js'));
      if (!sw.ok) fail(failures, `sw.js HTTP ${sw.status}`);
      else {
        if (!/javascript/i.test(sw.contentType)) fail(failures, `sw.js: Content-Type ${JSON.stringify(sw.contentType)} (a worker must be JavaScript)`);
        if (checkCache) for (const f of checkCacheControl('sw.js', sw.cacheControl, 'revalidate')) fail(failures, f);
        if (sha256(sw.buf) !== swLocal.sha256) fail(failures, 'sw.js differs from build/sw.js (a stale worker precaches the old build)');
        else ok('sw.js matches build/');
        // Every precached file must be the build's: workbox caches whatever it is served
        // under the build's revision, so a stale file would stick until the next deploy.
        const urls = parsePrecacheUrls(sw.buf.toString('utf8'));
        let drift = 0;
        for (const rel of urls) {
          const local = built.get(rel);
          const live = await fetchBuf(joinUrl(args.url, rel)).catch(() => null);
          if (!local) fail(failures, `sw.js precaches ${rel}, which build/ does not have`);
          else if (!live?.ok) fail(failures, `precached ${rel}: HTTP ${live?.status ?? 'error'} — the worker cannot install`);
          else if (sha256(live.buf) !== local.sha256) fail(failures, `precached ${rel} differs from build/`);
          else continue;
          drift += 1;
        }
        if (!drift) ok(`sw.js precaches ${urls.length} files, every one served as built`);
      }
    } catch (err) {
      fail(failures, `sw.js fetch threw: ${err instanceof Error ? err.message : err}`);
    }
  }

  const liveBuildId = parseBuildIdMeta(htmlDec.text);
  const localBuildIdPath = path.join(args.buildDir, 'BUILD_ID');
  const localBuildId = fs.existsSync(localBuildIdPath)
    ? fs.readFileSync(localBuildIdPath, 'utf8').trim()
    : null;
  if (!liveBuildId) {
    fail(failures, 'directory URL carries no <meta name="build-id">');
  } else if (!localBuildId) {
    fail(failures, 'build/BUILD_ID missing');
  } else if (liveBuildId !== localBuildId) {
    fail(failures, `build-id mismatch live=${liveBuildId} local=${localBuildId}`);
  } else {
    ok(`build-id matches ${liveBuildId}`);
  }

  const refs = parseAssetRefs(htmlDec.text);
  const entryRel = parseEntryScript(htmlDec.text);
  console.log(`directory named ${refs.length} src/href refs; entry=${entryRel || '(none)'}`);

  for (const ref of refs) {
    const abs = joinUrl(args.url, ref);
    // A ref may carry a query (the stamped `watershed_native.*?v=<stamp>`);
    // build/ holds the bare file, so match on the path without it.
    const absPath = abs.split('?')[0];
    const refPath = ref.split('?')[0];
    const fromBuild = [...built.keys()].find((k) => absPath.endsWith(k) || refPath.replace(/^\.\//, '') === k);
    if (!fromBuild) {
      fail(failures, `asset the directory URL names is absent from build/: ${ref}`);
      continue;
    }
    let liveAsset;
    try {
      liveAsset = await fetchBuf(abs);
    } catch (err) {
      fail(failures, `asset fetch threw ${ref}: ${err instanceof Error ? err.message : err}`);
      continue;
    }
    if (!liveAsset.ok) {
      fail(failures, `asset HTTP ${liveAsset.status}: ${ref}`);
      continue;
    }
    if (checkCache && (HASHED_ASSET_RE.test(fromBuild) || STAMPED_NATIVE_RE.test(ref))) {
      const cacheFailures = checkCacheControl(fromBuild, liveAsset.cacheControl, 'immutable');
      for (const f of cacheFailures) fail(failures, f);
      if (!cacheFailures.length) ok(`asset ${fromBuild}: Cache-Control ${JSON.stringify(liveAsset.cacheControl)}`);
    }
    const local = built.get(fromBuild);
    if (liveAsset.buf.length !== local.size || sha256(liveAsset.buf) !== local.sha256) {
      fail(
        failures,
        `asset drift ${fromBuild}: live size=${liveAsset.buf.length} sha=${sha256(liveAsset.buf).slice(0, 12)} vs build size=${local.size} sha=${local.sha256.slice(0, 12)}`,
      );
    } else {
      ok(`asset ${fromBuild} size+sha256 match build/`);
    }
  }

  const liveNativeBufs = new Map();
  for (const name of ['watershed_native.js', 'watershed_native.wasm']) {
    const local = built.get(name);
    if (!local) {
      fail(failures, `build/ missing ${name}`);
      continue;
    }
    let liveNative;
    try {
      liveNative = await fetchBuf(joinUrl(args.url, name));
    } catch (err) {
      fail(failures, `${name} fetch threw: ${err instanceof Error ? err.message : err}`);
      continue;
    }
    if (!liveNative.ok) {
      fail(failures, `${name} HTTP ${liveNative.status}`);
      continue;
    }
    if (checkCache) {
      const cacheFailures = checkCacheControl(name, liveNative.cacheControl, 'revalidate');
      for (const f of cacheFailures) fail(failures, f);
      if (!cacheFailures.length) ok(`${name}: Cache-Control ${JSON.stringify(liveNative.cacheControl)}`);
    }
    liveNativeBufs.set(name, liveNative.buf);
    const liveSize = liveNative.buf.length;
    if (liveSize !== local.size) {
      fail(failures, `${name} size live=${liveSize} HEAD/build=${local.size}`);
    } else {
      ok(`${name} size ${liveSize} matches build/`);
    }
    if (sha256(liveNative.buf) !== local.sha256) {
      fail(failures, `${name} sha256 differs from build/`);
    }
  }

  const glue = built.get('watershed_native.js');
  const wasm = built.get('watershed_native.wasm');
  if (glue && wasm) {
    // Pair equality vs HEAD is the glue AND wasm both matching build/ — already
    // failed individually above. Call it out as a pair if either missed.
    const pairOk = !failures.some((f) => f.startsWith('watershed_native.js size') || f.startsWith('watershed_native.wasm size'));
    if (pairOk) ok('glue/wasm pair sizes both equal HEAD/build');
  }

  if (zipped.ok) {
    for (const [rel, info] of built) {
      const z = zipped.files.get(rel);
      if (z == null) {
        // hashed assets may be skipped when sizes match; unhashed must be in zip
        if (!rel.startsWith('assets/')) {
          fail(failures, `unhashed ${rel} in build/ but not in zip manifest`);
        }
      } else if (z !== info.size) {
        fail(failures, `zip size ${rel} zip=${z} build=${info.size}`);
      }
    }
  }

  if (entryRel) {
    const entryAbs = joinUrl(args.url, entryRel);
    let entry;
    try {
      entry = await fetchBuf(entryAbs);
    } catch (err) {
      fail(failures, `entry bundle fetch threw: ${err instanceof Error ? err.message : err}`);
      entry = null;
    }
    if (entry && entry.ok) {
      const text = entry.buf.toString('utf8');
      if (!text.includes('WasmInitTimeoutError')) {
        fail(failures, 'served entry bundle missing WasmInitTimeoutError');
      } else {
        ok('entry bundle contains WasmInitTimeoutError');
      }
      // The browser throws WasmProvenanceMismatchError (and the game drops to the
      // TypeScript fallbacks) when the stamp compiled into the entry bundle differs
      // from sha256(glue||wasm) of the pair served beside it.
      const liveGlue = liveNativeBufs.get('watershed_native.js');
      const liveWasm = liveNativeBufs.get('watershed_native.wasm');
      if (liveGlue && liveWasm) {
        const liveStamp = nativePairStamp(liveGlue, liveWasm);
        if (bundleDeclaresStamp(text, liveStamp)) {
          ok(`entry bundle declares the served WASM pair's stamp ${liveStamp}`);
        } else {
          fail(
            failures,
            `entry bundle does not declare the served WASM pair's stamp ${liveStamp} — ` +
              'the bundle and watershed_native.{js,wasm} are from different builds ' +
              '(the browser logs provenance-mismatch and falls back to TypeScript); redeploy the whole build/',
          );
        }
      }
      if (!text.includes('negotiateBootGraphics')) {
        fail(failures, 'served entry bundle missing negotiateBootGraphics');
      } else {
        ok('entry bundle contains negotiateBootGraphics');
      }
    } else if (entry) {
      fail(failures, `entry bundle HTTP ${entry.status}`);
    }
  } else {
    fail(failures, 'directory URL names no module entry script');
  }

  const { loadEnv } = await import('vite'); // here, not above: the unit tests import this file under jsdom
  const leagueUrl = leagueBaseUrl(loadEnv('production', REPO_ROOT).VITE_LEAGUE_URL);
  const nativeWasm = path.join(args.buildDir, 'watershed_native.wasm');
  if (leagueUrl && fs.existsSync(nativeWasm)) {
    const { origin } = new URL(args.url);
    const fingerprint = fs.readFileSync(path.join(REPO_ROOT, 'src/experience/simFingerprint.generated.ts'), 'utf8');
    const here = {
      wasm: sha256(fs.readFileSync(nativeWasm)).slice(0, 16),
      sim: /SIM_FINGERPRINT = '([0-9a-f]+)'/.exec(fingerprint)?.[1],
    };
    try {
      const reply = await fetchLeagueHealth(leagueUrl, origin);
      const leagueFailures = checkLeagueHealth(reply, { origin, here });
      for (const f of leagueFailures) fail(failures, f);
      if (!leagueFailures.length) ok(`league: ${leagueUrl} is ${reply.health.state}, season ${reply.health.season}, and verifies this build's runs`);
    } catch (err) {
      fail(failures, `league: ${leagueUrl}/healthz did not answer: ${err instanceof Error ? err.message : err}`);
    }
  }

  if (args.skipRender) {
    note('render check skipped (--skip-render)');
  } else {
    console.log(`\nRendering ${args.url} in headless Chrome`);
    const render = await renderCheck(args.url, builtIndexText == null ? null : parseTitle(builtIndexText), {
      serviceWorker: built.has('sw.js'),
    });
    for (const f of render.failures) fail(failures, f);
    if (render.info && !render.failures.length) {
      ok(
        `render: characterSet=${render.info.characterSet} title=${JSON.stringify(render.info.title)} scripts=${render.info.scripts}` +
          (render.info.sw ? `; service worker installed, scope ${render.info.sw.scope}` : ''),
      );
    }
  }

  console.log('');
  if (failures.length) {
    console.log(`VERDICT: NOT LIVE  (${failures.length} check(s) failed)`);
    process.exit(1);
  }
  console.log(args.skipRender ? 'VERDICT: LIVE (render check skipped)' : 'VERDICT: LIVE');
  process.exit(0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err);
    console.log('VERDICT: NOT LIVE');
    process.exit(1);
  });
}
