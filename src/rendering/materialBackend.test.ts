import {
  hasSceneResolvedTsl,
  isMaterialBackend,
  parseMaterialBackendParam,
  pinSessionMaterialBackend,
  requestedMaterialBackend,
  resetSessionMaterialBackend,
  resolveMaterialBackend,
  type MaterialBackendEnvironment,
} from './materialBackend';

/** A browser that can host a node renderer, so only the flags under test vary. */
const capable = (over: Partial<MaterialBackendEnvironment> = {}): MaterialBackendEnvironment => ({
  search: '',
  stored: null,
  nodeRendererSupported: true,
  ...over,
});

describe('resolveMaterialBackend', () => {
  it('defaults to node materials (TSL) — #609', () => {
    expect(resolveMaterialBackend(capable())).toEqual({
      backend: 'tsl',
      reason: 'default-tsl',
    });
  });

  it('keeps ?material=glsl as the escape hatch over the default', () => {
    expect(resolveMaterialBackend(capable({ search: '?material=glsl' }))).toEqual({
      backend: 'glsl',
      reason: 'query-glsl',
    });
  });

  it('honours a stored GLSL debug-panel choice, with its own reason', () => {
    expect(resolveMaterialBackend(capable({ stored: 'glsl' }))).toEqual({
      backend: 'glsl',
      reason: 'stored-glsl',
    });
  });

  it('falls back to GLSL by default where no node renderer can exist', () => {
    expect(resolveMaterialBackend(capable({ nodeRendererSupported: false }))).toEqual({
      backend: 'glsl',
      reason: 'unsupported',
    });
  });

  it('selects TSL for ?material=tsl', () => {
    expect(resolveMaterialBackend(capable({ search: '?material=tsl' }))).toEqual({
      backend: 'tsl',
      reason: 'query-tsl',
    });
  });

  it('lets ?material=glsl override a stored TSL preference', () => {
    expect(
      resolveMaterialBackend(capable({ search: '?material=glsl', stored: 'tsl' })),
    ).toEqual({ backend: 'glsl', reason: 'query-glsl' });
  });

  it('honours the stored debug-panel preference when no query param is set', () => {
    expect(resolveMaterialBackend(capable({ stored: 'tsl' }))).toEqual({
      backend: 'tsl',
      reason: 'stored-tsl',
    });
  });

  it('collapses any TSL request to GLSL when no node renderer can exist', () => {
    expect(
      resolveMaterialBackend(capable({ search: '?material=tsl', nodeRendererSupported: false })),
    ).toEqual({ backend: 'glsl', reason: 'unsupported' });
    expect(
      resolveMaterialBackend(capable({ stored: 'tsl', nodeRendererSupported: false })),
    ).toEqual({ backend: 'glsl', reason: 'unsupported' });
  });

  it('ignores an unrecognised ?material value', () => {
    expect(resolveMaterialBackend(capable({ search: '?material=wgsl' }))).toEqual({
      backend: 'tsl',
      reason: 'default-tsl',
    });
  });

  it('accepts a query string with or without the leading ?', () => {
    expect(resolveMaterialBackend(capable({ search: 'material=tsl' })).backend).toBe('tsl');
  });
});

describe('parseMaterialBackendParam', () => {
  it('returns null when the parameter is absent or invalid', () => {
    expect(parseMaterialBackendParam('')).toBeNull();
    expect(parseMaterialBackendParam('?material=')).toBeNull();
    expect(parseMaterialBackendParam('?material=metal')).toBeNull();
  });

  it('reads both valid values', () => {
    expect(parseMaterialBackendParam('?material=tsl')).toBe('tsl');
    expect(parseMaterialBackendParam('?material=glsl')).toBe('glsl');
  });
});

describe('isMaterialBackend', () => {
  it('narrows only the two known backends', () => {
    expect(isMaterialBackend('glsl')).toBe(true);
    expect(isMaterialBackend('tsl')).toBe(true);
    expect(isMaterialBackend('webgpu')).toBe(false);
    expect(isMaterialBackend(null)).toBe(false);
  });
});

describe('session pin (renderer fallback)', () => {
  afterEach(() => resetSessionMaterialBackend());

  it('wins over ?material=tsl and a stored preference once the renderer fell back', () => {
    pinSessionMaterialBackend({ backend: 'glsl', reason: 'renderer-fallback' });
    const env = capable({ search: '?material=tsl', stored: 'tsl' });
    expect(resolveMaterialBackend(env)).toEqual({ backend: 'glsl', reason: 'renderer-fallback' });
    expect(requestedMaterialBackend(env)).toEqual({ backend: 'glsl', reason: 'renderer-fallback' });
  });

  it('records a host resolving tsl from the live URL / storage, but not the renderer request', () => {
    requestedMaterialBackend({ stored: 'tsl', nodeRendererSupported: true });
    expect(hasSceneResolvedTsl()).toBe(false);
    // Injected query strings are pure lookups (tests, tools), not hosts.
    resolveMaterialBackend(capable({ search: '?material=tsl' }));
    expect(hasSceneResolvedTsl()).toBe(false);
    resolveMaterialBackend({ stored: 'tsl', nodeRendererSupported: true });
    expect(hasSceneResolvedTsl()).toBe(true);
  });
});
