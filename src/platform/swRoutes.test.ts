import { describe, expect, it } from 'vitest';
import { PRECACHE_IGNORED_PARAMS, RUNTIME_CACHES, classifyRequest, isCacheUrlsMessage } from './swRoutes';

const scope = 'https://example.test/watershed/';
const at = (rel: string) => new URL(rel, scope);

describe('classifyRequest (#597 E.2)', () => {
  it('caches content-hashed chunks first, and leaves unhashed assets/ files to the network', () => {
    expect(classifyRequest(at('assets/Workshop-BeGY1OxJ.js'), scope)).toBe('assets');
    expect(classifyRequest(at('assets/basis_transcoder-VXdx5NbI.wasm'), scope)).toBe('assets');
    expect(classifyRequest(at('assets/readme.txt'), scope)).toBeNull();
  });

  it('splits a pack into its revalidated manifest and its stamped files', () => {
    expect(classifyRequest(at('packs/glacier/manifest.json'), scope)).toBe('pack-manifest');
    expect(classifyRequest(at('packs/glacier/ice.bridge.glb?v=0123456789abcdef'), scope)).toBe('pack-file');
    // Unstamped, a pack file can change in place: revalidate it like the manifest.
    expect(classifyRequest(at('packs/glacier/ice.bridge.glb'), scope)).toBe('pack-manifest');
  });

  it('treats public/ media as revalidated in the background', () => {
    for (const rel of ['textures/Rock031_Color.ktx2', 'sounds/splash.mp3', 'levels/gentle-creek.json', 'Rock031_1K-JPG_Color.jpg', 'collision.wav']) {
      expect(classifyRequest(at(rel), scope), rel).toBe('media');
    }
  });

  it('never routes navigations, the worker itself, other methods, other directories or other origins', () => {
    expect(classifyRequest(at('index.html'), scope)).toBeNull();
    expect(classifyRequest(at('sw.js'), scope)).toBeNull();
    expect(classifyRequest(at('watershed_native.wasm?v=0123456789abcdef'), scope)).toBeNull(); // precached
    expect(classifyRequest(at('assets/Workshop-BeGY1OxJ.js'), scope, 'POST')).toBeNull();
    expect(classifyRequest(new URL('https://example.test/other/assets/x-BeGY1OxJ.js'), scope)).toBeNull();
    expect(classifyRequest(new URL('https://cdn.test/watershed/assets/x-BeGY1OxJ.js'), scope)).toBeNull();
  });

  it('names one cache per kind of content', () => {
    expect(RUNTIME_CACHES['pack-manifest']).toBe(RUNTIME_CACHES['pack-file']);
    expect(new Set(Object.values(RUNTIME_CACHES)).size).toBe(3);
  });

  it('ignores the stamp parameter when matching the precache', () => {
    expect(PRECACHE_IGNORED_PARAMS.some((re) => re.test('v'))).toBe(true);
    expect(PRECACHE_IGNORED_PARAMS.some((re) => re.test('map'))).toBe(false);
  });
});

describe('isCacheUrlsMessage', () => {
  it('accepts only the warm-up message shape', () => {
    expect(isCacheUrlsMessage({ type: 'WATERSHED_CACHE_URLS', urls: ['a', 'b'] })).toBe(true);
    expect(isCacheUrlsMessage({ type: 'WATERSHED_CACHE_URLS', urls: [1] })).toBe(false);
    expect(isCacheUrlsMessage({ type: 'SKIP_WAITING' })).toBe(false);
    expect(isCacheUrlsMessage(null)).toBe(false);
    expect(isCacheUrlsMessage('WATERSHED_CACHE_URLS')).toBe(false);
  });
});
