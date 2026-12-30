import { describe, expect, it } from 'vitest';
import { checkSegmentIndex, findSegmentIndexLiterals } from './check-segment-index.mjs';

const lines = (code: string): string[] => findSegmentIndexLiterals('probe.ts', code).map((v) => v.code);

describe('check-segment-index', () => {
  it('passes on src/', () => {
    expect(checkSegmentIndex().violations).toEqual([]);
  });

  it('catches the shapes #681 removed', () => {
    expect(lines('if (currentSegmentIndex >= 20 && currentSegmentIndex <= 22) {}')).toHaveLength(2);
    expect(lines('const x = segmentId === 22;')).toHaveLength(1);
    expect(lines('switch (segmentIndex) { case 13: break; case 14: break; }')).toHaveLength(2);
    expect(lines("const P: Record<number, string> = { 13: 'approach' }; const y = P[segmentIndex];")).toHaveLength(1);
    expect(lines('function f(detail) { const index = detail.segmentIndex; return index === 15; }')).toEqual(['index === 15']);
    expect(lines('const a = 14 !== args.currentSegmentIndex;')).toHaveLength(1);
    expect(lines('const b = [13, 14].includes(segIdx) || new Set([29]).has(segment.id);')).toHaveLength(2);
    expect(lines('const c = segment!.index > 19;')).toHaveLength(1);
  });

  it('leaves the first segment, "none", other indices and other variables alone', () => {
    expect(lines('if (segmentIndex === 0 || currentSegmentIndex === -1 || segmentId >= 0) {}')).toEqual([]);
    expect(lines('if (index < 4) {} if (segmentCount > 20) {} if (segmentsX < 1) {}')).toEqual([]);
    expect(lines('if (segmentIndex === waterfall.index) {}')).toEqual([]);
    // A local named after one in another block is not one.
    expect(lines('{ const i = segmentIndex; use(i); } { const i = 3; if (i === 2) {} }')).toEqual([]);
  });
});
