// @vitest-environment node
// @ts-expect-error — a plain .mjs build script, no declarations.
import { findSegmentLiterals } from './check-segment-literals.mjs';

const lines = (source: string): string[] => findSegmentLiterals(source).map((f: { text: string }) => f.text);

describe('check-segment-literals', () => {
  it('flags a segment index compared with a literal, however it is spelled', () => {
    expect(lines('if (segmentIndex === 14) {}')).toHaveLength(1);
    expect(lines('const b = currentSegmentIndex >= 20 && currentSegmentIndex <= 22;')).toHaveLength(2);
    expect(lines('if (14 === detail.segmentIndex) {}')).toHaveLength(1);
    expect(lines('if (segment.id !== 30) {}')).toHaveLength(1);
    expect(lines('const index = detail.segmentIndex; if (index === 15) {}')).toHaveLength(1);
    expect(lines('const { segmentIndex: i } = detail; if (i < 3) {}')).toHaveLength(1);
    expect(lines('switch (segmentIndex) { case 13: break; case 14: break; case 0: break; }')).toEqual(['13', '14']);
    expect(lines('if ((frame?.segmentIndex ?? 0) === -3) {}')).toHaveLength(1);
  });

  it('allows 0, other numbers and non-literal comparisons', () => {
    expect(lines('if (segmentIndex === 0 || segmentId > 0) {}')).toEqual([]);
    expect(lines('if (segmentIndex === fallIndex) {}')).toEqual([]);
    expect(lines('if (totalSegments > 12 && segmentsX === 40 && particleIndex === 3) {}')).toEqual([]);
  });
});
