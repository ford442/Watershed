/**
 * riverVoice.worklet.ts — AudioWorklet processor for the river voice.
 *
 * The synthesis is C++ (emscripten/river_voice.cpp → watershed_voice.wasm, a
 * standalone module with no imports): the page fetches and verifies its bytes and
 * hands them over in `processorOptions`; they are compiled here, synchronously
 * (an AudioWorkletGlobalScope has no fetch), and bound through the generated
 * VOICE_ABI table (riverVoiceEngine.ts). Each `process` renders one quantum on the
 * module's fixed heap: no JS DSP, no allocation per quantum.
 *
 * Frames come from the sim worker over a MessagePort the page connected once
 * (`frames`): worker → audio thread, never through the main thread. The voice
 * ramps every parameter to each frame over the frame's dt, so the audio
 * interpolates between frames; with none for 0.4 s it fades out by itself.
 *
 * Bundled by Vite as its own chunk (`?worker&url` in riverVoiceWorklet.ts).
 * Runs in AudioWorkletGlobalScope: no DOM, no Three.js, no `window`.
 */

import { createRiverVoiceEngine, instantiateVoiceModule, type RiverVoiceEngine } from '../riverVoice/riverVoiceEngine';
import {
  RIVER_VOICE_PROCESSOR,
  type RiverVoiceFailure,
  type RiverVoiceMessage,
  type RiverVoiceProcessorOptions,
} from '../riverVoice/riverVoiceMessages';

// AudioWorkletGlobalScope globals (not in the DOM lib this project compiles with).
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: { processorOptions?: unknown });
}

/** Render block: one quantum (a larger quantum is rendered in blocks of this). */
const BLOCK = 128;

class RiverVoiceProcessor extends AudioWorkletProcessor {
  private engine: RiverVoiceEngine | null = null;
  private frames: MessagePort | null = null;
  private alive = true;

  constructor(options?: { processorOptions?: RiverVoiceProcessorOptions }) {
    super(options);
    const init = options?.processorOptions;
    try {
      if (!init?.wasm) throw new Error('no wasm bytes');
      this.engine = createRiverVoiceEngine(instantiateVoiceModule(init.wasm), sampleRate, init.seed, BLOCK);
    } catch (error) {
      const failure: RiverVoiceFailure = { type: 'failed', error: error instanceof Error ? error.message : String(error) };
      this.port.postMessage(failure);
    }
    this.port.onmessage = (event: MessageEvent<RiverVoiceMessage>) => this.onControl(event.data);
  }

  private readonly onFrame = (event: MessageEvent<unknown>) => {
    const frame = event.data;
    // A refused frame (non-finite, out of range) leaves the voice as it was.
    if (frame instanceof Float32Array) this.engine?.push(frame);
  };

  private onControl(message: RiverVoiceMessage | undefined): void {
    switch (message?.type) {
      case 'frames':
        this.closeFrames();
        this.frames = message.port;
        this.frames.onmessage = this.onFrame;
        return;
      case 'reset':
        this.engine?.reset();
        return;
      case 'dispose':
        this.alive = false;
        this.closeFrames();
        this.engine?.dispose();
        this.engine = null;
        return;
      default:
    }
  }

  private closeFrames(): void {
    if (!this.frames) return;
    this.frames.onmessage = null;
    this.frames.close();
    this.frames = null;
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    const left = out?.[0];
    const right = out?.[1];
    const engine = this.engine;
    if (engine && left && right) {
      if (left.length === BLOCK) {
        engine.render(left, right);
      } else {
        for (let at = 0; at < left.length; at += BLOCK) {
          const end = Math.min(left.length, at + BLOCK);
          engine.render(left.subarray(at, end), right.subarray(at, end));
        }
      }
    }
    // Returning false lets the node be collected once the page drops it.
    return this.alive;
  }
}

registerProcessor(RIVER_VOICE_PROCESSOR, RiverVoiceProcessor);
