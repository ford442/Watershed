/**
 * scriptRecorder.ts — a pilot's run written down as an input script (`?input=script:`), so the page
 * can play it: the input smokes' fixtures for the taught reach and the expedition.
 *
 * Headless only: never imported by app code (scripts/check-dependency-direction.mjs).
 */
import type { ScriptedDevice } from '../../input/scriptedRun';
import type { HeadlessInput } from './stepHeadless';

export type ScriptRow = number[];

/** A key is all or nothing; a pad's stick and a thumb's are not. */
const SHAPE: Readonly<Record<ScriptedDevice, { x: number; y: number }>> = {
  'keyboard-mouse': { x: 1, y: 1 },
  gamepad: { x: 0.78, y: 0.86 },
  touch: { x: 0.7, y: 0.92 },
};

const round = (v: number, step: number): number => Math.round(v / step) * step;
const tidy = (v: number): number => Number(v.toFixed(3));

/** `pilot`, its stick shaped like `device`, every change written to `rows`. The run is driven by what is written. */
export function recordScript(pilot: HeadlessInput, device: ScriptedDevice, rows: ScriptRow[]): HeadlessInput {
  const shape = SHAPE[device];
  const look: [number, number] = [0, 0];
  let frame = 0;
  return {
    source: {
      id: 'scripted',
      poll(out, frameIdx, dtMs) {
        pilot.source.poll(out, frameIdx, dtMs);
        out.moveX = tidy(out.moveX * shape.x);
        out.moveY = tidy(out.moveY * shape.y);
        const [yaw, pitch] = pilot.look()!;
        look[0] = tidy(round(yaw, 0.02));
        look[1] = tidy(round(pitch, 0.02));
        const row = [frame, out.moveX, out.moveY, out.paddleL, out.paddleR, out.buttons, look[0], look[1]];
        const last = rows[rows.length - 1];
        if (!last || row.some((v, i) => i > 0 && v !== last[i])) rows.push(row);
        frame += 1;
      },
      dispose() {},
    },
    look: () => look,
  };
}

/** The script as a file: one row a line, so a re-record reads as the frames that changed. */
export const scriptText = (device: ScriptedDevice, rows: readonly ScriptRow[]): string =>
  `{\n  "version": 1,\n  "dtMs": 16.6667,\n  "device": "${device}",\n  "frames": [\n${rows.map((r) => `    ${JSON.stringify(r)}`).join(',\n')}\n  ]\n}\n`;
