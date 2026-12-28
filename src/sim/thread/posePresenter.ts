/**
 * posePresenter — which pose a render frame draws from the sim thread's newest row (#661 A).
 *
 * The sim's answer to a frame's input cannot reach the page inside that frame (a message is
 * delivered between tasks, and a rAF callback is one), so every frame draws from the row
 * before. Three ways to do it, kept side by side because the ADR compares them:
 *
 *   - `interpolate` — between the last two steps, one step behind the row. Smooth at any
 *     display rate, and never a pose the sim did not reach; the latest of the three.
 *   - `latest`      — the row's position as it is.
 *   - `extrapolate` — the position carried along the row's own velocity to the time the page
 *     has sent. An input is in the velocity on the step that reads it and in the position a
 *     step later, so this draws the step the sim is about to take: at 60 Hz, today's latency back
 *     (not below it, where today's page steps twice a frame). It cannot know of a contact in that
 *     step, and overshoots for a frame.
 */
import { SIM_DT } from '../core/SimCore';
import { SimThreadField as F } from './simThreadProtocol';

export type PosePresentation = 'interpolate' | 'latest' | 'extrapolate';

/** `?simThread=`: `1` is the ADR's choice, the names pick one to compare. */
export function parsePresentation(raw: string | null): PosePresentation {
  return raw === 'interpolate' || raw === 'latest' ? raw : 'extrapolate';
}

/** The furthest a pose is carried past its row (s): a stalled sim stops the picture, it does not fling it. */
export const MAX_LEAD_SEC = 3 * SIM_DT;

export interface PresentedPose {
  x: number;
  y: number;
  z: number;
  /** The newest send whose input this pose shows. */
  seq: number;
}

/** Write the pose to draw into `out`. `clock` is every second the page has sent, this frame's included. */
export function presentPose(mode: PosePresentation, row: Float64Array, clock: number, out: PresentedPose): void {
  const x = row[F.PX]!;
  const y = row[F.PY]!;
  const z = row[F.PZ]!;
  switch (mode) {
    case 'interpolate': {
      const back = 1 - Math.min(1, Math.max(0, row[F.AHEAD]! / SIM_DT));
      out.x = x + (row[F.PREV_X]! - x) * back;
      out.y = y + (row[F.PREV_Y]! - y) * back;
      out.z = z + (row[F.PREV_Z]! - z) * back;
      out.seq = back < 1 ? row[F.POSITION_SEQ]! : row[F.PREV_SEQ]!;
      return;
    }
    case 'latest':
      out.x = x;
      out.y = y;
      out.z = z;
      out.seq = row[F.POSITION_SEQ]!;
      return;
    case 'extrapolate': {
      const lead = Math.min(MAX_LEAD_SEC, Math.max(0, row[F.AHEAD]! + clock - row[F.CLOCK]!));
      out.x = x + row[F.VX]! * lead;
      out.y = y + row[F.VY]! * lead;
      out.z = z + row[F.VZ]! * lead;
      out.seq = lead > 0 ? row[F.VELOCITY_SEQ]! : row[F.POSITION_SEQ]!;
      return;
    }
  }
}
