import { describe, expect, it } from 'vitest';
import { SIM_DT } from '../core/SimCore';
import { MAX_LEAD_SEC, parsePresentation, presentPose, type PosePresentation } from './posePresenter';
import { SIM_THREAD_ROW, SimThreadField as F } from './simThreadProtocol';

/** A body moving +Z at 60 m/s (one metre a step), answered at clock 1 s. */
function answer(ahead = 0): Float64Array {
  const row = new Float64Array(SIM_THREAD_ROW);
  row[F.CLOCK] = 1;
  row[F.AHEAD] = ahead;
  row[F.PZ] = 10;
  row[F.PREV_Z] = 9;
  row[F.VZ] = 60;
  row[F.VELOCITY_SEQ] = 7;
  row[F.POSITION_SEQ] = 6;
  row[F.PREV_SEQ] = 5;
  return row;
}

function draw(mode: PosePresentation, row: Float64Array, clock: number) {
  const out = { x: 0, y: 0, z: 0, seq: 0 };
  presentPose(mode, row, clock, out);
  return out;
}

describe('posePresenter', () => {
  it('reads the flag: names pick a mode, anything else is the default', () => {
    expect(['1', null, 'extrapolate', 'latest', 'interpolate'].map(parsePresentation)).toEqual([
      'extrapolate',
      'extrapolate',
      'extrapolate',
      'latest',
      'interpolate',
    ]);
  });

  it('interpolates one step behind the row', () => {
    expect(draw('interpolate', answer(), 1)).toMatchObject({ z: 9, seq: 5 });
    const half = draw('interpolate', answer(SIM_DT / 2), 1);
    expect(half.z).toBeCloseTo(9.5, 9);
    expect(half.seq).toBe(6);
  });

  it('draws the row as it is, whatever has been sent since', () => {
    expect(draw('latest', answer(), 1 + SIM_DT)).toMatchObject({ z: 10, seq: 6 });
  });

  it('carries the pose to the time the page has sent', () => {
    const next = draw('extrapolate', answer(), 1 + SIM_DT);
    expect(next.z).toBeCloseTo(11, 9);
    expect(next.seq).toBe(7);
    // Nothing sent since: the row's own pose, which its newest input has not moved yet.
    expect(draw('extrapolate', answer(), 1)).toMatchObject({ z: 10, seq: 6 });
  });

  it('counts the seconds the sim has not stepped yet', () => {
    expect(draw('extrapolate', answer(SIM_DT / 2), 1 + SIM_DT / 2).z).toBeCloseTo(11, 9);
  });

  it('stops carrying a pose the sim has not followed up', () => {
    expect(draw('extrapolate', answer(), 5).z).toBeCloseTo(10 + 60 * MAX_LEAD_SEC, 9);
  });
});
