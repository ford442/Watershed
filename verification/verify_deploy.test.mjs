import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  HASHED_ASSET_RE,
  REVALIDATED_RE,
  STAMPED_NATIVE_RE,
  checkCacheControl,
  bundleDeclaresStamp,
  checkDirectoryDocuments,
  checkHtaccess,
  checkHtaccessCachePolicy,
  checkIsolationHeaders,
  checkIsolationParity,
  checkLeagueHealth,
  checkPreviewConfig,
  checkWebManifest,
  decodeHtml,
  isLocalUrl,
  nativePairStamp,
  parseAssetRefs,
  parseBuildIdMeta,
  parseContentType,
  parseEntryScript,
  parseManifestLink,
  parsePrecacheUrls,
  parseTitle,
} from './verify_deploy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The 729 bytes https://test.1ink.us/watershed/ served on 2026-10-04: UTF-8, no BOM,
// labelled `text/html; charset=utf-16`, which Chrome decodes as UTF-16LE (zero scripts).
const LIVE_BODY = fs.readFileSync(path.join(here, 'fixtures', 'live-dir-2026-10-04.html'));
const LIVE_TEXT = LIVE_BODY.toString('utf8');
const UTF8 = 'text/html; charset=utf-8';
const UTF16 = 'text/html; charset=utf-16';

describe('verify_deploy predicates', () => {
  it('flags UTF-16LE BOM as not utf-8', () => {
    const buf = Buffer.from([0xff, 0xfe, 0x3c, 0x00, 0x68, 0x00]);
    const dec = decodeHtml(buf);
    expect(dec.encoding).toBe('utf-16le');
    expect(dec.encoding === 'utf-8').toBe(false);
    expect(dec.ok).toBe(false);
  });

  it('reads utf-8 HTML labelled charset=utf-8 as utf-8', () => {
    const buf = Buffer.from('<!DOCTYPE html><meta name="build-id" content="abc" />', 'utf8');
    const dec = decodeHtml(buf, UTF8);
    expect(dec.encoding).toBe('utf-8');
    expect(dec.source).toBe('transport');
    expect(parseBuildIdMeta(dec.text)).toBe('abc');
  });

  it('extracts module entry and asset refs', () => {
    const html = `<script type="module" crossorigin src="./assets/index-8Gl23hpQ.js"></script>
<link rel="stylesheet" href="./assets/index-oyc_X4uC.css">`;
    expect(parseEntryScript(html)).toBe('./assets/index-8Gl23hpQ.js');
    expect(parseAssetRefs(html)).toEqual([
      './assets/index-8Gl23hpQ.js',
      './assets/index-oyc_X4uC.css',
    ]);
  });

  it('missing build-id meta is null', () => {
    expect(parseBuildIdMeta('<title>WATERSHED</title>')).toBeNull();
  });

  it('reads the title', () => {
    expect(parseTitle(LIVE_TEXT)).toBe('WATERSHED');
    expect(parseTitle('<html></html>')).toBeNull();
  });
});

describe('decodeHtml follows browser order (BOM, Content-Type, <meta charset>)', () => {
  it('the live body under charset=utf-16 is a failure, not UTF-8 text', () => {
    expect(LIVE_BODY.length).toBe(729);
    const dec = decodeHtml(LIVE_BODY, UTF16);
    expect(dec.ok).toBe(false);
    expect(dec.encoding).toBe('utf-16le');
    expect(dec.source).toBe('transport');
    expect(dec.text).not.toContain('<!DOCTYPE');
    expect(dec.text).not.toBe(LIVE_TEXT);
    expect(dec.problems.join('\n')).toMatch(/utf-16/i);
  });

  it('a BOM-less UTF-8 body under charset=utf-8 passes', () => {
    const dec = decodeHtml(LIVE_BODY, UTF8);
    expect(dec.ok).toBe(true);
    expect(dec.encoding).toBe('utf-8');
    expect(dec.problems).toEqual([]);
    expect(dec.text).toBe(LIVE_TEXT);
  });

  it('a UTF-8 BOM wins over a utf-16 label, but the label is still reported', () => {
    const body = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), LIVE_BODY]);
    const dec = decodeHtml(body, UTF16);
    expect(dec.encoding).toBe('utf-8');
    expect(dec.source).toBe('bom');
    expect(dec.text).toBe(LIVE_TEXT);
    expect(dec.ok).toBe(false);
    expect(dec.problems.join('\n')).toMatch(/charset=utf-16/);
  });

  it('the pre-2026-09-26 shadow (UTF-16LE + BOM, charset=utf-16) is not UTF-8', () => {
    const body = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(LIVE_TEXT, 'utf16le')]);
    const dec = decodeHtml(body, UTF16);
    expect(dec.encoding).toBe('utf-16le');
    expect(dec.source).toBe('bom');
    expect(dec.text).toBe(LIVE_TEXT);
    expect(dec.ok).toBe(false);
  });

  it('with no charset header, <meta charset> decides', () => {
    const dec = decodeHtml(LIVE_BODY, 'text/html');
    expect(dec.source).toBe('meta');
    expect(dec.encoding).toBe('utf-8');
    expect(dec.ok).toBe(true);
  });

  it('with no charset anywhere the browser default (windows-1252) is not UTF-8', () => {
    const dec = decodeHtml(Buffer.from('<!DOCTYPE html><title>x</title>'), 'text/html');
    expect(dec.source).toBe('default');
    expect(dec.encoding).toBe('windows-1252');
    expect(dec.ok).toBe(false);
  });

  it('a non-UTF-8 transport label fails even when the meta tag says utf-8', () => {
    const dec = decodeHtml(LIVE_BODY, 'text/html; charset=iso-8859-1');
    expect(dec.ok).toBe(false);
    expect(dec.encoding).toBe('windows-1252');
  });

  it('parses Content-Type parameters (first charset wins, quotes allowed)', () => {
    expect(parseContentType('Text/HTML; Charset="UTF-16"')).toEqual({ essence: 'text/html', charset: 'UTF-16' });
    expect(parseContentType('text/html; charset=utf-8; charset=utf-16').charset).toBe('utf-8');
    expect(parseContentType('text/html').charset).toBeNull();
    expect(parseContentType(undefined)).toEqual({ essence: '', charset: null });
  });
});

describe('checkDirectoryDocuments', () => {
  const index = { buf: LIVE_BODY, contentType: 'text/html' };

  it('passes when the directory URL and index.html are the build document', () => {
    const dir = { buf: LIVE_BODY, contentType: UTF8 };
    const res = checkDirectoryDocuments({ dir, index, builtIndexText: LIVE_TEXT });
    expect(res.failures).toEqual([]);
  });

  it('fails the live 2026-10-04 state: directory labelled utf-16, index.html fine', () => {
    const dir = { buf: LIVE_BODY, contentType: UTF16 };
    const res = checkDirectoryDocuments({ dir, index, builtIndexText: LIVE_TEXT });
    expect(res.failures.length).toBeGreaterThan(0);
    expect(res.failures.some((f) => f.startsWith('directory URL:') && /utf-16/i.test(f))).toBe(true);
    expect(res.failures.some((f) => /different documents/.test(f))).toBe(true);
    expect(res.failures.some((f) => f.startsWith('index.html:'))).toBe(false);
  });

  it('fails when the directory URL and index.html decode to different documents', () => {
    const other = Buffer.from(LIVE_TEXT.replace('6dae9a5', 'beefcafe'), 'utf8');
    const dir = { buf: other, contentType: UTF8 };
    const res = checkDirectoryDocuments({ dir, index, builtIndexText: LIVE_TEXT });
    expect(res.failures.some((f) => /different documents/.test(f))).toBe(true);
    expect(res.failures.some((f) => f.startsWith('directory URL: decoded document is not build/index.html'))).toBe(true);
  });

  it('fails when both are the same UTF-8 document but not the build', () => {
    const dir = { buf: LIVE_BODY, contentType: UTF8 };
    const res = checkDirectoryDocuments({ dir, index, builtIndexText: LIVE_TEXT.replace('6dae9a5', 'beefcafe') });
    expect(res.failures).toHaveLength(2);
    expect(res.failures.every((f) => /not build\/index\.html/.test(f))).toBe(true);
  });
});

describe('checkIsolationHeaders', () => {
  it('fails on COEP and only notes COOP', () => {
    const res = checkIsolationHeaders('directory URL', { coep: 'require-corp', coop: 'same-origin' });
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]).toMatch(/require-corp/);
    expect(res.notes).toHaveLength(1);
  });

  it('passes with neither header', () => {
    expect(checkIsolationHeaders('index.html', { coep: null, coop: null })).toEqual({ failures: [], notes: [] });
  });
});

describe('checkHtaccess', () => {
  const shipped = fs.readFileSync(path.join(here, '..', 'public', '.htaccess'), 'utf8');

  it('accepts public/.htaccess', () => {
    expect(checkHtaccess(shipped)).toEqual([]);
  });

  it('rejects a file that sets COEP or COOP', () => {
    for (const header of ['Cross-Origin-Embedder-Policy "require-corp"', 'Cross-Origin-Opener-Policy "same-origin"']) {
      for (const verb of ['Header set', 'Header always set', 'Header always append']) {
        const failures = checkHtaccess(`${shipped}\n${verb} ${header}\n`);
        expect(failures.join('\n')).toMatch(/cross-origin isolation/);
      }
    }
  });

  it('ignores commented-out directives and accepts `unset`', () => {
    const text = `${shipped}\n# Header set Cross-Origin-Embedder-Policy "require-corp"\n`;
    expect(checkHtaccess(text)).toEqual([]);
    expect(shipped).toMatch(/Header always unset Cross-Origin-Embedder-Policy/);
  });

  it('rejects a file without DirectoryIndex or the UTF-8 charset lines', () => {
    expect(checkHtaccess(shipped.replace(/^\s*DirectoryIndex.*$/m, '')).join('\n')).toMatch(/DirectoryIndex/);
    expect(checkHtaccess(shipped.replace(/^\s*AddDefaultCharset.*$/m, '')).join('\n')).toMatch(/AddDefaultCharset/);
    expect(checkHtaccess(shipped.replace('.wasm', '')).join('\n')).toMatch(/\.wasm/);
  });

  it('requires the web manifest MIME type (#597 E.2)', () => {
    expect(shipped).toMatch(/AddType application\/manifest\+json \.webmanifest/);
    expect(checkHtaccess(shipped.replace(/^\s*AddType.*$/m, '')).join('\n')).toMatch(/manifest\+json/);
  });

  it('guards every block with IfModule so a missing module is not an HTTP 500', () => {
    const opens = shipped.match(/<IfModule\s/g) ?? [];
    const closes = shipped.match(/<\/IfModule>/g) ?? [];
    expect(opens.length).toBeGreaterThanOrEqual(3);
    expect(opens.length).toBe(closes.length);
  });
});

describe('cache policy (#485 D)', () => {
  const shipped = fs.readFileSync(path.join(here, '..', 'public', '.htaccess'), 'utf8');

  it('a hashed asset needs max-age of a year and immutable', () => {
    expect(checkCacheControl('a.js', 'public, max-age=31536000, immutable', 'immutable')).toEqual([]);
    expect(checkCacheControl('a.js', 'public, max-age=31536000', 'immutable')).toHaveLength(1);
    expect(checkCacheControl('a.js', 'public, max-age=3600, immutable', 'immutable')).toHaveLength(1);
    expect(checkCacheControl('a.js', null, 'immutable')).toHaveLength(1);
  });

  it('an unhashed file must revalidate', () => {
    expect(checkCacheControl('index.html', 'no-cache', 'revalidate')).toEqual([]);
    expect(checkCacheControl('index.html', 'no-store', 'revalidate')).toEqual([]);
    expect(checkCacheControl('index.html', 'max-age=0, must-revalidate', 'revalidate')).toEqual([]);
    expect(checkCacheControl('index.html', 'public, max-age=31536000, immutable', 'revalidate')).toHaveLength(1);
    expect(checkCacheControl('index.html', null, 'revalidate')).toHaveLength(1);
  });

  it('names split the way the .htaccess FilesMatch splits them', () => {
    for (const n of ['index-BsUHTGG_.js', 'vendor-three-CUndWYA-.js', 'rapier_wasm3d_bg-Dl0GQskJ.wasm', 'index-C3D_Oega.css']) {
      expect(HASHED_ASSET_RE.test(n), n).toBe(true);
      expect(REVALIDATED_RE.test(n), n).toBe(false);
    }
    for (const n of ['index.html', 'BUILD_ID', 'watershed_native.js', 'watershed_native.wasm', 'sw.js', 'manifest.webmanifest']) {
      expect(REVALIDATED_RE.test(n), n).toBe(true);
      expect(HASHED_ASSET_RE.test(n), n).toBe(false);
    }
  });

  it('the shipped .htaccess carries both rules, and removing either is caught', () => {
    expect(checkHtaccessCachePolicy(shipped)).toEqual([]);
    expect(checkHtaccessCachePolicy(shipped.replace(/immutable/g, 'public')).join('\n')).toMatch(/immutable/);
    expect(checkHtaccessCachePolicy(shipped.replace(/"no-cache"/g, '"public"')).join('\n')).toMatch(/no-cache/);
  });

  it('the service worker and the manifest revalidate (#597 E.2), and dropping either is caught', () => {
    expect(checkHtaccessCachePolicy(shipped.replace('|sw\\.js', '')).join('\n')).toMatch(/sw\.js/);
    expect(checkHtaccessCachePolicy(shipped.replace('|manifest\\.webmanifest', '')).join('\n')).toMatch(/manifest\.webmanifest/);
  });

  it('treats the stamped emcc pair (the URL the loader fetches) as immutable, the bare name not', () => {
    expect(STAMPED_NATIVE_RE.test('./watershed_native.wasm?v=da29e1786a1939b6')).toBe(true);
    expect(STAMPED_NATIVE_RE.test('watershed_native.js?x=1&v=da29e1786a1939b6')).toBe(true);
    expect(STAMPED_NATIVE_RE.test('./watershed_native.wasm')).toBe(false);
    expect(STAMPED_NATIVE_RE.test('./watershed_native.wasm?v=unknown')).toBe(false);
    // Dropping the stamped-form <If> is caught.
    const withoutIf = shipped.replace(/<If [^\n]*>[\s\S]*?<\/If>/, '');
    expect(checkHtaccessCachePolicy(withoutIf).join('\n')).toMatch(/stamped/);
  });

  it('is skipped against a local preview and enforced elsewhere', () => {
    for (const u of ['http://127.0.0.1:4179/', 'http://localhost:4173/', 'http://[::1]:4173/', 'http://x.localhost/']) {
      expect(isLocalUrl(u), u).toBe(true);
    }
    for (const u of ['https://test.1ink.us/watershed/', 'https://storage.noahcohn.com/', 'not a url']) {
      expect(isLocalUrl(u), u).toBe(false);
    }
  });
});

describe('preview / live isolation parity (#502 E)', () => {
  it('passes when both send nothing, fails when preview alone is isolated', () => {
    expect(checkIsolationParity({ coep: null, coop: null }, { coep: null, coop: null })).toEqual([]);
    const failures = checkIsolationParity({ coep: 'require-corp', coop: 'same-origin' }, { coep: null, coop: null });
    expect(failures).toHaveLength(2);
    expect(failures[0]).toMatch(/vite preview sends Cross-Origin-Embedder-Policy: require-corp but live sends \(none\)/);
  });

  it('the committed vite.config.ts preview block sends no COOP/COEP', () => {
    const text = fs.readFileSync(path.join(here, '..', 'vite.config.ts'), 'utf8');
    expect(checkPreviewConfig(text)).toEqual([]);
    const isolated = "  preview: {\n    port: 4173,\n    headers: { 'Cross-Origin-Embedder-Policy': 'require-corp' },\n  },\n";
    expect(checkPreviewConfig(isolated)).toHaveLength(1);
  });
});

describe('WASM provenance stamp (the #469 provenance-mismatch)', () => {
  const root = path.resolve(here, '..');
  const glue = fs.readFileSync(path.join(root, 'public', 'watershed_native.js'));
  const wasm = fs.readFileSync(path.join(root, 'public', 'watershed_native.wasm'));
  const declared = fs
    .readFileSync(path.join(root, 'src', 'systems', 'water', 'wasmArtifactStamp.ts'), 'utf8')
    .match(/WASM_ARTIFACT_STAMP = '([^']+)'/)?.[1];

  it('the committed pair hashes to the stamp the bundle is compiled against', () => {
    expect(nativePairStamp(glue, wasm)).toBe(declared);
  });

  it('matches only a bundle that embeds the served pair stamp', () => {
    const stamp = nativePairStamp(glue, wasm);
    expect(bundleDeclaresStamp(`x={stamp:"${stamp}"}`, stamp)).toBe(true);
    expect(bundleDeclaresStamp(`const S='${stamp}';`, stamp)).toBe(true);
    // 2026-10-07 live bundle: stamped 48807a27dda538ad, served pair hashes to e2d26214c2863608.
    expect(bundleDeclaresStamp('x={stamp:"48807a27dda538ad"}', stamp)).toBe(false);
  });
});

describe('installable shell (#597 E.2)', () => {
  const dirUrl = 'https://example.test/watershed/';
  const manifestUrl = `${dirUrl}manifest.webmanifest`;
  const files = new Set(['icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png']);
  const hasFile = (rel) => files.has(rel);
  const good = {
    name: 'Watershed',
    short_name: 'Watershed',
    start_url: './',
    scope: './',
    display: 'fullscreen',
    icons: [
      { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };

  it('finds the manifest link the plugin injects', () => {
    expect(parseManifestLink('<head><link rel="icon" href="a.png"><link rel="manifest" href="./manifest.webmanifest"></head>')).toBe(
      './manifest.webmanifest',
    );
    expect(parseManifestLink('<link href="x.webmanifest" rel="manifest" />')).toBe('x.webmanifest');
    expect(parseManifestLink('<head></head>')).toBeNull();
  });

  it('accepts the shipped manifest shape', () => {
    expect(checkWebManifest(good, { manifestUrl, dirUrl, hasFile })).toEqual([]);
    // A query on start_url (a launch flag) still starts in the directory.
    expect(checkWebManifest({ ...good, start_url: './?source=pwa' }, { manifestUrl, dirUrl, hasFile })).toEqual([]);
  });

  it('rejects a start_url or scope outside the directory (a root-relative path on a sub-directory deploy)', () => {
    expect(checkWebManifest({ ...good, start_url: '/' }, { manifestUrl, dirUrl, hasFile }).join('\n')).toMatch(/start_url/);
    expect(checkWebManifest({ ...good, scope: '/' }, { manifestUrl, dirUrl, hasFile }).join('\n')).toMatch(/scope/);
  });

  it('rejects a browser display mode, missing icon sizes and icons the build lacks', () => {
    expect(checkWebManifest({ ...good, display: 'browser' }, { manifestUrl, dirUrl, hasFile }).join('\n')).toMatch(/display/);
    const only512 = { ...good, icons: good.icons.slice(1) };
    expect(checkWebManifest(only512, { manifestUrl, dirUrl, hasFile }).join('\n')).toMatch(/192x192/);
    // A maskable-only 192 does not count for "any".
    const maskable192 = { ...good, icons: [{ ...good.icons[0], purpose: 'maskable' }, good.icons[1]] };
    expect(checkWebManifest(maskable192, { manifestUrl, dirUrl, hasFile }).join('\n')).toMatch(/192x192/);
    expect(checkWebManifest(good, { manifestUrl, dirUrl, hasFile: () => false })).toHaveLength(3);
    expect(checkWebManifest({ ...good, name: undefined, short_name: undefined }, { manifestUrl, dirUrl, hasFile })).toHaveLength(1);
  });

  it('reads the precache list workbox injects into sw.js', () => {
    const sw = 'precacheAndRoute([{"revision":"abc","url":"index.html"},{"revision":null,"url":"assets/index-AbCdEf12.js"}],{});';
    expect(parsePrecacheUrls(sw)).toEqual(['index.html', 'assets/index-AbCdEf12.js']);
  });
});

describe('the league behind a build that has one (#660 D)', () => {
  const origin = 'https://test.1ink.us';
  const here = { wasm: '05bbf51d848b4f12', sim: '88bd46ad' };
  const health = { ok: true, state: 'verifying', season: 1, queued: 0, builds: [{ key: 'a', abi: 20, ...here }] };
  const good = { status: 200, allowOrigin: origin, health };

  it('accepts a service that answers this page and has its build', () => {
    expect(checkLeagueHealth(good, { origin, here })).toEqual([]);
    const older = { key: 'b', abi: 19, wasm: '0', sim: '0' };
    expect(checkLeagueHealth({ ...good, health: { ...health, builds: [older, ...health.builds] } }, { origin, here })).toEqual([]);
  });

  it('rejects one that is down, does not allow the page, or cannot verify what the page plays', () => {
    expect(checkLeagueHealth({ ...good, status: 503, health: { ...health, ok: false, state: 'superseded' } }, { origin, here })).toEqual([
      expect.stringMatching(/HTTP 503, state "superseded"/),
    ]);
    expect(checkLeagueHealth({ ...good, allowOrigin: null }, { origin, here })).toEqual([expect.stringMatching(/LEAGUE_ORIGINS/)]);
    expect(checkLeagueHealth(good, { origin, here: { ...here, sim: 'ffffffff' } })).toEqual([expect.stringMatching(/deploy the service of this commit/)]);
    expect(checkLeagueHealth({ status: 502, allowOrigin: null, health: null }, { origin, here })).toHaveLength(3);
  });
});
