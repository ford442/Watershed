import { afterEach, describe, expect, it } from 'vitest';
import { editQuery, parseQueryFlags, queryFlags, queryParam } from './queryFlags';

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('queryFlags (#521 E)', () => {
  it('treats ?debug=1 and ?debug=true as the same switch', () => {
    expect(parseQueryFlags('?debug=1').debug).toBe(true);
    expect(parseQueryFlags('debug=true').debug).toBe(true);
    expect(parseQueryFlags('?debug=0').debug).toBe(false);
    expect(parseQueryFlags('?debug=yes').debug).toBe(false);
    expect(parseQueryFlags('').debug).toBe(false);
  });

  it('reads presence flags with or without a value', () => {
    expect(parseQueryFlags('?no-pointer-lock').noPointerLock).toBe(true);
    expect(parseQueryFlags('?no-pointer-lock=1').noPointerLock).toBe(true);
    expect(parseQueryFlags('?no-pointer-lock=0').noPointerLock).toBe(false);
    expect(parseQueryFlags('?map=meander').noPointerLock).toBe(false);
  });

  it('?warmup=1 opts the shader warm-up back in (scripted pages skip it otherwise)', () => {
    expect(parseQueryFlags('?warmup=1').warmup).toBe(true);
    expect(parseQueryFlags('?warmup=0').warmup).toBe(false);
    expect(parseQueryFlags('?input=script:/x.json').warmup).toBe(false);
  });

  it('reserves adaptive resolution for an explicitly scripted valve sweep', () => {
    expect(parseQueryFlags('?renderScaleSweep=1').renderScaleSweep).toBe(true);
    expect(parseQueryFlags('?renderScaleSweep=0').renderScaleSweep).toBe(false);
    // The benchmark holds both itself.
    expect(parseQueryFlags('?bench=1')).toMatchObject({ bench: true, renderScaleSweep: true });
    expect(parseQueryFlags('?bench=quick').bench).toBe(true);
    expect(parseQueryFlags('?bench=0').bench).toBe(false);
  });

  it('keeps ?simThread= off unless it names something (#661 A)', () => {
    expect(['', '?simThread=0', '?simThread=1', '?simThread=latest'].map((s) => parseQueryFlags(s).simThread)).toEqual([
      null,
      null,
      '1',
      'latest',
    ]);
  });

  it('returns a frozen object', () => {
    const flags = parseQueryFlags('?map=delta&vehicle=raft');
    expect(Object.isFrozen(flags)).toBe(true);
    expect(flags.map).toBe('delta');
    expect(flags.vehicle).toBe('raft');
  });

  it('parses the page once per query string: the same object until the URL changes', () => {
    window.history.replaceState(null, '', '/?debug=true&input=script:/a.json');
    const a = queryFlags();
    expect(queryFlags()).toBe(a);
    expect(a.debug).toBe(true);
    expect(a.input).toBe('script:/a.json');
    window.history.replaceState(null, '', '/?debug=1');
    const b = queryFlags();
    expect(b).not.toBe(a);
    expect(b.debug).toBe(true);
    expect(b.input).toBeNull();
  });

  it('editQuery rewrites the URL in place and the next read sees it', () => {
    window.history.replaceState(null, '', '/?map=meander');
    editQuery((p) => p.set('wireframe', '1'));
    expect(queryFlags().wireframe).toBe(true);
    expect(queryParam('map')).toBe('meander');
    editQuery((p) => p.delete('wireframe'));
    expect(queryFlags().wireframe).toBe(false);
  });

  it('editQuery keeps the fragment (a shared #river= link survives the boot map sync)', () => {
    window.history.replaceState(null, '', '/?map=meander#river=abc');
    editQuery((p) => p.set('map', 'glacial'));
    expect(window.location.search).toBe('?map=glacial');
    expect(window.location.hash).toBe('#river=abc');
    window.history.replaceState(null, '', '/');
  });
});
