/**
 * riverVoiceEngine.ts — the river voice's wasm (watershed_voice.wasm), bound.
 *
 * One voice, its frame block and two output channels on the module's fixed heap
 * (no growth: the views made here stay valid for the module's life). Runs in the
 * AudioWorkletGlobalScope (worklets/riverVoice.worklet.ts) and in Node (the digest
 * and perf tests), so it touches no DOM and allocates nothing per call.
 *
 * The module is standalone (STANDALONE_WASM, no glue): it imports nothing, so it
 * instantiates with an empty import object, and `_initialize` (its static
 * constructors) runs once before the first export. Every wv_* export is checked
 * against the generated VOICE_ABI table by name and arity, and the version
 * against VOICE_ABI_VERSION, before anything is called (WASM.md, watershed_voice).
 */
import {
  VOICE_ABI,
  VOICE_ABI_VERSION,
  VOICE_FRAME_FLOATS,
  VOICE_MAX_RENDER_FRAMES,
  type RiverVoiceExports,
  type VoiceAbiFunctionName,
} from './voiceAbi.generated';
import { WS_OK } from '../../water/wasmAbi.generated';
import type { PerSecond, WsStatus } from '../../water/wasmUnits';

/** The bound module: every wv_* export under its TS name, and the heap. */
export interface BoundVoiceModule {
  readonly abi: RiverVoiceExports;
  readonly heap: Float32Array;
}

/**
 * Bind an instantiated watershed_voice module. Throws when an export is missing,
 * has the wrong arity, or the module reports another ABI version.
 */
export function bindVoiceModule(instance: WebAssembly.Instance): BoundVoiceModule {
  const raw = instance.exports;
  const memory = raw['memory'];
  if (!(memory instanceof WebAssembly.Memory)) throw new Error('watershed_voice: no exported memory');
  const init = raw['_initialize'];
  if (typeof init === 'function') (init as () => void)();
  const abi = {} as Record<VoiceAbiFunctionName, (...args: number[]) => number>;
  for (const name of Object.keys(VOICE_ABI) as VoiceAbiFunctionName[]) {
    const fn = raw[`wv_${name}`];
    if (typeof fn !== 'function') throw new Error(`watershed_voice: missing export wv_${name}`);
    if (fn.length !== VOICE_ABI[name].arity) {
      throw new Error(`watershed_voice: wv_${name} takes ${fn.length} arguments, the ABI says ${VOICE_ABI[name].arity}`);
    }
    abi[name] = fn as (...args: number[]) => number;
  }
  const bound = abi as unknown as RiverVoiceExports;
  const version = bound.getVersion();
  if (version !== VOICE_ABI_VERSION) {
    throw new Error(`watershed_voice: ABI ${version}, this build expects ${VOICE_ABI_VERSION}`);
  }
  return { abi: bound, heap: new Float32Array(memory.buffer) };
}

/** Compile and instantiate the voice's bytes synchronously (an AudioWorkletGlobalScope has no fetch). */
export function instantiateVoiceModule(bytes: BufferSource): BoundVoiceModule {
  return bindVoiceModule(new WebAssembly.Instance(new WebAssembly.Module(bytes), {}));
}

/** One voice on the module's heap. */
export interface RiverVoiceEngine {
  /** The next VoiceFrame (VOICE_FRAME_FLOATS floats): WS_OK, or the refusal (the voice is unchanged). */
  push(frame: ArrayLike<number>): WsStatus;
  /** Render `left.length` (= `right.length`, at most the engine's block) samples; WS_OK or the refusal. */
  render(left: Float32Array, right: Float32Array): WsStatus;
  /** Silence now; the next frame ramps up from there. */
  reset(): void;
  /** Free the voice and its buffers. Further calls are no-ops. */
  dispose(): void;
}

/**
 * A voice at `sampleRate`, rendering at most `block` samples per call (128: one
 * render quantum). Throws when the rate is out of range or the heap is exhausted.
 */
export function createRiverVoiceEngine(
  module: BoundVoiceModule,
  sampleRate: number,
  seed: number,
  block = 128,
): RiverVoiceEngine {
  const { abi, heap } = module;
  if (!(block >= 1 && block <= VOICE_MAX_RENDER_FRAMES)) throw new RangeError(`river voice block ${block}`);
  const rate: PerSecond = sampleRate;
  const voice = abi.createVoice(rate, seed >>> 0);
  if (voice === 0) throw new RangeError(`river voice: no voice at ${sampleRate} Hz`);
  const framePtr = abi.allocateVoiceBuffer(VOICE_FRAME_FLOATS);
  const leftPtr = abi.allocateVoiceBuffer(block);
  const rightPtr = abi.allocateVoiceBuffer(block);
  const release = () => {
    abi.freeVoiceBuffer(framePtr);
    abi.freeVoiceBuffer(leftPtr);
    abi.freeVoiceBuffer(rightPtr);
    abi.destroyVoice(voice);
  };
  if (framePtr === 0 || leftPtr === 0 || rightPtr === 0) {
    release();
    throw new RangeError('river voice: heap exhausted');
  }
  const frame = heap.subarray(framePtr >>> 2, (framePtr >>> 2) + VOICE_FRAME_FLOATS);
  const left = heap.subarray(leftPtr >>> 2, (leftPtr >>> 2) + block);
  const right = heap.subarray(rightPtr >>> 2, (rightPtr >>> 2) + block);
  let alive = true;
  return {
    push(values) {
      if (!alive || values.length !== VOICE_FRAME_FLOATS) return 0;
      for (let i = 0; i < VOICE_FRAME_FLOATS; i += 1) frame[i] = values[i];
      return abi.pushVoiceFrame(voice, framePtr);
    },
    render(outLeft, outRight) {
      const n = outLeft.length;
      if (!alive || n > block || outRight.length !== n) return 0;
      const status = abi.renderVoice(voice, leftPtr, rightPtr, n);
      if (status === WS_OK) {
        outLeft.set(n === block ? left : left.subarray(0, n));
        outRight.set(n === block ? right : right.subarray(0, n));
      }
      return status;
    },
    reset() {
      if (alive) abi.resetVoice(voice);
    },
    dispose() {
      if (!alive) return;
      alive = false;
      release();
    },
  };
}
