/**
 * The river voice on the page's graph, against a mocked AudioContext (jsdom has
 * no Web Audio) and the real THREE.Audio: the node rides a THREE.Audio under
 * canyon acoustics, its gain is River × duck, and the page's only traffic with
 * the processor is the one-time frame port, reset and dispose.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { RIVER_GAIN, createRiverVoice, riverVoiceOnNode } from './riverVoice';
import { readVoiceListener } from './voiceListener';

function fakeParam(value = 0) {
  return { value, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() };
}
const fakeNode = (extra: Record<string, unknown> = {}) => ({ connect: vi.fn(), disconnect: vi.fn(), ...extra });

function fakeListener() {
  const gains: ReturnType<typeof fakeParam>[] = [];
  const ctx = {
    currentTime: 0,
    sampleRate: 48000,
    createGain: () => {
      const gain = fakeParam(1);
      gains.push(gain);
      return fakeNode({ gain });
    },
  };
  const input = fakeNode();
  return { listener: { context: ctx, getInput: () => input } as unknown as THREE.AudioListener, gains };
}

function fakeWorkletNode() {
  return { ...fakeNode(), port: { postMessage: vi.fn(), onmessage: null as unknown } } as unknown as AudioWorkletNode & {
    port: { postMessage: ReturnType<typeof vi.fn> };
  };
}

afterEach(() => vi.restoreAllMocks());

describe('riverVoiceOnNode', () => {
  it('carries the node under canyon acoustics as the rapids stem, linked once to the sim worker', () => {
    const { listener } = fakeListener();
    const node = fakeWorkletNode();
    const routeAcoustics = vi.fn();
    const unrouteAcoustics = vi.fn();
    const unlink = vi.fn();
    let connect: ((port: MessagePort) => void) | null = null;
    const voice = riverVoiceOnNode(
      { listener, routeAcoustics, unrouteAcoustics, link: (c) => ((connect = c), unlink) },
      node,
    );
    expect(routeAcoustics).toHaveBeenCalledWith(voice.audio, 'rapids');
    expect(readVoiceListener().active).toBe(true);

    const port = { fake: 'port' } as unknown as MessagePort;
    connect!(port);
    expect(node.port.postMessage).toHaveBeenCalledWith({ type: 'frames', port }, [port]);

    voice.reset();
    expect(node.port.postMessage).toHaveBeenLastCalledWith({ type: 'reset' }, []);
    voice.dispose();
    expect(node.port.postMessage).toHaveBeenLastCalledWith({ type: 'dispose' }, []);
    expect(unlink).toHaveBeenCalledTimes(1);
    expect(unrouteAcoustics).toHaveBeenCalledWith(voice.audio);
    expect(readVoiceListener().active).toBe(false);
    voice.dispose();
    expect(unlink).toHaveBeenCalledTimes(1);
  });

  it('sets the gain from the River channel and the caption duck, only when it moves', () => {
    const { listener, gains } = fakeListener();
    const voice = riverVoiceOnNode({ listener, link: () => () => {} }, fakeWorkletNode());
    const gain = gains[0]!;
    const writes = () => gain.setTargetAtTime.mock.calls.length;
    expect(voice.update(1 / 60, 1)).toBeCloseTo(RIVER_GAIN, 6);
    const after = writes();
    voice.update(1 / 60, 1);
    expect(writes()).toBe(after); // unchanged: no write
    expect(voice.update(1 / 60, 0.5)).toBeCloseTo(RIVER_GAIN * 0.5, 6);
    voice.duck(2);
    let g = 0;
    for (let i = 0; i < 30; i += 1) g = voice.update(1 / 60, 0.5);
    expect(g).toBeLessThan(RIVER_GAIN * 0.5 * 0.5);
    expect(voice.update(1 / 60, Number.NaN)).toBe(0);
    voice.dispose();
  });
});

describe('createRiverVoice', () => {
  it('resolves null when the worklet or the wasm cannot load (the river stays silent)', async () => {
    const { listener } = fakeListener();
    const createNode = vi.fn();
    expect(
      await createRiverVoice({ listener, loadWorklet: async () => false, loadWasm: async () => new ArrayBuffer(8), createNode }),
    ).toBeNull();
    expect(await createRiverVoice({ listener, loadWorklet: async () => true, loadWasm: async () => null, createNode })).toBeNull();
    expect(createNode).not.toHaveBeenCalled();
  });

  it('builds the node from the verified bytes when both load', async () => {
    const { listener } = fakeListener();
    const node = fakeWorkletNode();
    const bytes = new ArrayBuffer(8);
    const createNode = vi.fn(() => node);
    const voice = await createRiverVoice({
      listener,
      loadWorklet: async () => true,
      loadWasm: async () => bytes,
      createNode,
      link: () => () => {},
    });
    expect(createNode).toHaveBeenCalledWith(listener.context, bytes, expect.any(Number));
    expect(voice).not.toBeNull();
    voice?.dispose();
  });
});

describe('RiverVoice.listen', () => {
  it('writes the camera pose and the vehicle velocity for the next STEP, nothing once disposed', () => {
    const { listener } = fakeListener();
    const voice = riverVoiceOnNode({ listener, link: () => () => {} }, fakeWorkletNode());
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(4, 5, 6);
    camera.lookAt(new THREE.Vector3(4, 5, -100));
    voice.listen(camera, { x: 1, z: -3 });
    expect(readVoiceListener()).toMatchObject({ active: true, x: 4, y: 5, z: 6, vx: 1, vz: -3 });
    expect(readVoiceListener().fz).toBeCloseTo(-1, 6);
    voice.dispose();
    camera.position.set(0, 0, 0);
    voice.listen(camera, null);
    expect(readVoiceListener()).toMatchObject({ active: false, x: 4 });
  });
});
