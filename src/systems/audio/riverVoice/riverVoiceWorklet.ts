/**
 * riverVoiceWorklet.ts — page side of the river voice's AudioWorklet.
 *
 * Two assets, both content-hashed by Vite and precached like any other chunk:
 *   - the processor (`?worker&url`: its own bundle, the engine inlined);
 *   - watershed_voice.wasm (`?url`: committed next to this file by
 *     emscripten/build.sh, so `pnpm build` ships it without emcc).
 * The page fetches the wasm once, checks its sha256 against the stamp build.sh
 * wrote (VOICE_WASM_SHA), and hands a copy of the bytes to each node it makes;
 * the processor compiles them. Every failure (no AudioWorklet, a blocked
 * module, a fetch or hash mismatch) resolves to "no voice": the river is then
 * silent, nothing else changes.
 */

import riverVoiceWorkletUrl from '../worklets/riverVoice.worklet.ts?worker&url';
import voiceWasmUrl from './watershed_voice.wasm?url';
import { VOICE_WASM_SHA } from './voiceArtifactStamp';
import { RIVER_VOICE_PROCESSOR, type RiverVoiceProcessorOptions } from './riverVoiceMessages';
import { supportsAudioWorklet } from '../speedWindWorklet';
import { sha256Hex16 } from '../../water/wasmLoader';

// run-state: cache — one processor module load per AudioContext
const moduleLoads = new WeakMap<BaseAudioContext, Promise<boolean>>();
// run-state: cache — the verified wasm bytes, fetched once per page
let wasmLoad: Promise<ArrayBuffer | null> | null = null;

/** Fetch watershed_voice.wasm and check it against the stamp; null on any failure. Never rejects. */
export function fetchRiverVoiceWasm(
  url: string = voiceWasmUrl,
  expectedSha: string = VOICE_WASM_SHA,
  fetcher: typeof fetch = fetch,
): Promise<ArrayBuffer | null> {
  return fetcher(url)
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = await response.arrayBuffer();
      const sha = await sha256Hex16(new Uint8Array(bytes));
      if (sha !== expectedSha) throw new Error(`sha ${sha}, the stamp says ${expectedSha}`);
      return bytes;
    })
    .catch((error: unknown) => {
      console.info('[RiverVoice] watershed_voice.wasm unavailable, the river stays silent:', error);
      return null;
    });
}

/** The page's verified voice wasm (fetched on first use). */
export function riverVoiceWasm(): Promise<ArrayBuffer | null> {
  wasmLoad ??= fetchRiverVoiceWasm();
  return wasmLoad;
}

/** Load the processor module once per context; never rejects. */
export function loadRiverVoiceWorklet(ctx: BaseAudioContext, url: string = riverVoiceWorkletUrl): Promise<boolean> {
  const cached = moduleLoads.get(ctx);
  if (cached) return cached;
  const load = supportsAudioWorklet(ctx)
    ? ctx.audioWorklet.addModule(url).then(
        () => true,
        (error: unknown) => {
          console.info('[RiverVoice] AudioWorklet unavailable, the river stays silent:', error);
          return false;
        },
      )
    : Promise.resolve(false);
  moduleLoads.set(ctx, load);
  return load;
}

/** A stereo source node running the voice on `bytes` (copied in); null if the constructor throws. */
export function createRiverVoiceNode(ctx: BaseAudioContext, bytes: ArrayBuffer, seed: number): AudioWorkletNode | null {
  try {
    const processorOptions: RiverVoiceProcessorOptions = { wasm: bytes.slice(0), seed: seed >>> 0 };
    return new AudioWorkletNode(ctx, RIVER_VOICE_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions,
    });
  } catch (error) {
    console.info('[RiverVoice] could not create the voice node:', error);
    return null;
  }
}
