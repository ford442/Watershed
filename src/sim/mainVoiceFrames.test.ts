// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getVoiceStepTap } from '../systems/audio/riverVoice/voiceListener';
import type { SweSim, SweStepInput } from '../systems/water/sweSim';
import { linkVoiceToMainThread } from './mainVoiceFrames';
import { computeVoiceFrame, createVoiceFrame, type VoiceFrameListener } from './riverVoiceFrame';

const N = 40;
const flat = (value: number) => new Float32Array(N * N).fill(value);
const grid = { h: flat(0.1), u: flat(1), w: flat(-2), b: flat(0), width: N, height: N, dx: 0.5 } as unknown as SweSim;
const input: SweStepInput = { dt: 1 / 60, g: 9.81, H: 1, originX: 0, originZ: 0, events: [] };
const listener: VoiceFrameListener = { x: 10, z: 10, fx: 0, fz: -1, vx: 0, vz: 0, heightAboveSheet: 1 };

describe('linkVoiceToMainThread', () => {
  it('posts the frame the worker would have, splashes included, and stops on unlink', async () => {
    const frames: Float32Array[] = [];
    let port: MessagePort | null = null;
    const unlink = linkVoiceToMainThread((connected) => {
      port = connected;
      connected.onmessage = (event: MessageEvent<Float32Array>) => void frames.push(event.data);
    });
    const tap = getVoiceStepTap<SweSim, SweStepInput, VoiceFrameListener>()!;
    const cell = 20 * N + 26;
    tap.splash(cell, 0.4);
    tap.stepped(grid, input, listener, 55);
    // No listener (no voice playing): nothing to send, and the splash is not kept for later.
    tap.splash(cell, 9);
    tap.stepped(grid, input, null, 55);
    tap.stepped(grid, input, listener, 55);
    await expect.poll(() => frames.length).toBe(2);

    const field = { ...grid, originX: 0, originZ: 0, H: 1, g: 9.81 };
    const step = { dt: 1 / 60, discharge: 55, dischargeRef: 40 };
    const splashed = computeVoiceFrame(createVoiceFrame(), field, listener, { ...step, surface: [cell, 0.4] });
    const quiet = computeVoiceFrame(createVoiceFrame(), field, listener, { ...step, surface: [] });
    expect(splashed).not.toEqual(quiet);
    // The nominal discharge is a constant of the router; every other float is the worker's.
    const others = (f: Float32Array) => [...f].filter((_, i) => i !== 2);
    expect(others(frames[0]!)).toEqual(others(splashed));
    expect(others(frames[1]!)).toEqual(others(quiet));

    unlink();
    expect(getVoiceStepTap()).toBeNull();
    port!.close();
  });
});
