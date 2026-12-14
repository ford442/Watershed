/**
 * riverVoiceMessages.ts — what crosses into the river voice's AudioWorklet.
 *
 * Shared by the processor (worklets/riverVoice.worklet.ts) and the page side
 * (riverVoiceWorklet.ts); types and constants only, so the worklet bundle pulls
 * in nothing else from here.
 */

/** The processor's registered name. */
export const RIVER_VOICE_PROCESSOR = 'watershed-river-voice';

/** `processorOptions` of the node: the voice's verified wasm bytes and its noise seed. */
export interface RiverVoiceProcessorOptions {
  wasm: ArrayBuffer;
  seed: number;
}

/** Page → processor, on `node.port`. */
export type RiverVoiceMessage =
  /**
   * The audio thread's end of the frame channel. The other end is the sim worker's
   * (CONNECT_VOICE): every message on it is one VoiceFrame (a Float32Array of
   * VOICE_FRAME_FLOATS), applied the moment it arrives. A second one replaces the first.
   */
  | { type: 'frames'; port: MessagePort }
  /** Silence now (a run reset); the next frame ramps up from there. */
  | { type: 'reset' }
  /** Stop: the processor frees its voice and lets the node be collected. */
  | { type: 'dispose' };

/** Processor → page, on `node.port`: the voice could not start (the node stays silent). */
export interface RiverVoiceFailure {
  type: 'failed';
  error: string;
}
