// @vitest-environment node
/**
 * The river voice's AudioWorklet processor, run in Node against the committed
 * watershed_voice.wasm: the AudioWorkletGlobalScope's three globals are stubbed,
 * everything else is the shipped code. Frames arrive on a MessagePort whose other
 * end stands in for the sim worker — the page only hands the processor that port
 * once, and never touches a frame or a sample after.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RIVER_VOICE_PROCESSOR, type RiverVoiceMessage, type RiverVoiceProcessorOptions } from './riverVoiceMessages';
import { digestFrameAt } from '../../../testing/voiceDigestScenario';
import { VOICE_FRAME_FLOATS } from './voiceAbi.generated';

const WASM = readFileSync(resolve(__dirname, 'watershed_voice.wasm'));

interface Processor {
  port: MessagePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}
type ProcessorCtor = new (options: { processorOptions: RiverVoiceProcessorOptions }) => Processor;

const registered = new Map<string, ProcessorCtor>();
/** The page's side of each processor's `port`. */
const pagePorts = new WeakMap<Processor, MessagePort>();
const g = globalThis as Record<string, unknown>;

beforeAll(async () => {
  g['sampleRate'] = 48000;
  g['registerProcessor'] = (name: string, ctor: ProcessorCtor) => registered.set(name, ctor);
  g['AudioWorkletProcessor'] = class {
    readonly port: MessagePort;
    constructor() {
      const channel = new MessageChannel();
      this.port = channel.port1;
      pagePorts.set(this as unknown as Processor, channel.port2);
    }
  };
  await import('../worklets/riverVoice.worklet');
});

afterAll(() => {
  delete g['sampleRate'];
  delete g['registerProcessor'];
  delete g['AudioWorkletProcessor'];
});

const tick = () => new Promise((r) => setTimeout(r, 5));

function make(wasm: ArrayBuffer) {
  const Ctor = registered.get(RIVER_VOICE_PROCESSOR);
  if (!Ctor) throw new Error('the worklet registered no processor');
  const processor = new Ctor({ processorOptions: { wasm, seed: 7 } });
  const page = pagePorts.get(processor)!;
  const control = (message: RiverVoiceMessage, transfer: Transferable[] = []) =>
    processor.port.dispatchEvent(new MessageEvent('message', { data: message, ports: transfer as MessagePort[] }));
  const out = [new Float32Array(128), new Float32Array(128)];
  const rms = (quanta: number) => {
    let s = 0;
    for (let q = 0; q < quanta; q += 1) {
      processor.process([], [out]);
      for (const ch of out) for (const v of ch) s += v * v;
    }
    return Math.sqrt(s / (quanta * 256));
  };
  return { processor, page, control, rms };
}

describe('riverVoice.worklet', () => {
  it('plays the frames the sim worker posts on its port, and only those', async () => {
    const { page, control, rms } = make(WASM.buffer.slice(WASM.byteOffset, WASM.byteOffset + WASM.byteLength));
    const failures: unknown[] = [];
    page.onmessage = (e) => failures.push(e.data);
    expect(rms(8)).toBe(0); // no frame yet: silence

    // The page's one act: hand over the audio thread's end of the channel.
    const channel = new MessageChannel();
    control({ type: 'frames', port: channel.port2 }, [channel.port2]);
    const simWorker = channel.port1;
    const frame = new Float32Array(VOICE_FRAME_FLOATS);
    digestFrameAt(45, frame); // the digest's rapids
    for (let i = 0; i < 8; i += 1) {
      simWorker.postMessage(frame);
      await tick();
      rms(6);
    }
    expect(rms(32)).toBeGreaterThan(0.03);

    // A refused frame (NaN) changes nothing; a reset is silence now.
    const bad = frame.slice();
    bad[9] = Number.NaN;
    simWorker.postMessage(bad);
    await tick();
    expect(rms(8)).toBeGreaterThan(0.03);
    control({ type: 'reset' });
    expect(rms(4)).toBe(0);

    // Dispose: the processor lets the node go.
    control({ type: 'dispose' });
    const after = make(WASM.buffer.slice(0));
    after.control({ type: 'dispose' });
    expect(after.processor.process([], [[new Float32Array(128), new Float32Array(128)]])).toBe(false);
    expect(failures).toEqual([]);
    simWorker.close();
    page.close();
  });

  it('reports a module that will not instantiate, and stays silent', async () => {
    const { page, rms, control } = make(new Uint8Array([0, 97, 115, 109, 9, 9, 9, 9]).buffer);
    const got = new Promise((r) => {
      page.onmessage = (e) => r(e.data);
    });
    expect(await got).toMatchObject({ type: 'failed' });
    expect(rms(4)).toBe(0);
    control({ type: 'dispose' });
    page.close();
  });
});
