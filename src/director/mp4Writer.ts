/**
 * mp4Writer.ts — WebCodecs encoders feeding a mediabunny MP4 muxer.
 *
 * Video frames are encoded as the export renders them; the soundtrack is
 * rendered after the last frame (offlineAudio.ts) and encoded then. mediabunny
 * holds the video packets until the audio catches up (its packet buffering),
 * which the in-memory target does anyway: the file is built in memory and
 * handed back as one buffer.
 *
 * mediabunny is a dependency of this lazy chunk only (Director pages), and
 * the chunk is left off the service worker's precache (scripts/precache-plan.mjs).
 */
import {
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedVideoPacketSource,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';
import type { AudioPick, VideoPick } from './codecPick';

/** Frames the encoder may hold before the export waits for it. */
export const ENCODE_QUEUE_HIGH_WATER = 8;
/** Audio frames per AudioData handed to the encoder. */
const AUDIO_CHUNK_FRAMES = 4096;

export interface Mp4Session {
  readonly video: VideoPick;
  readonly audio: AudioPick | null;
  /** Encode one frame (the caller closes it). */
  encodeFrame(frame: VideoFrame, keyFrame: boolean): void;
  /** Resolves once the encoder holds at most `max` frames. */
  drain(max: number): Promise<void>;
  /** Encode the soundtrack (planar float), then finish the file. */
  finish(audio: AudioBuffer | null): Promise<ArrayBuffer>;
  cancel(): Promise<void>;
}

export function createMp4Session(video: VideoPick, audio: AudioPick | null, fps: number): Mp4Session {
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const videoSource = new EncodedVideoPacketSource(video.codec);
  output.addVideoTrack(videoSource, { frameRate: fps });
  const audioSource = audio ? new EncodedAudioPacketSource(audio.codec) : null;
  if (audioSource) output.addAudioTrack(audioSource);
  const started = output.start();

  let failure: Error | null = null;
  const fail = (error: unknown) => {
    failure ??= error instanceof Error ? error : new Error(String(error));
  };
  // Packets reach the muxer in decode order, one chain per track. The two chains
  // are never awaited one before the other: the muxer may hold video until audio arrives.
  let videoChain: Promise<void> = started;
  let audioChain: Promise<void> = started;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      const packet = EncodedPacket.fromEncodedChunk(chunk);
      videoChain = videoChain.then(() => videoSource.add(packet, meta)).catch(fail);
    },
    error: fail,
  });
  videoEncoder.configure(video.config);

  const waiters: (() => void)[] = [];
  videoEncoder.addEventListener('dequeue', () => {
    while (waiters.length > 0) waiters.shift()!();
  });

  const throwIfFailed = () => {
    if (failure) throw failure;
  };

  return {
    video,
    audio,
    encodeFrame(frame, keyFrame) {
      throwIfFailed();
      videoEncoder.encode(frame, { keyFrame });
    },
    async drain(max) {
      while (videoEncoder.encodeQueueSize > max) {
        throwIfFailed();
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
      throwIfFailed();
    },
    async finish(buffer) {
      await videoEncoder.flush();
      videoEncoder.close();
      throwIfFailed();
      if (audio && audioSource && buffer) {
        const audioEncoder = new AudioEncoder({
          output: (chunk, meta) => {
            const packet = EncodedPacket.fromEncodedChunk(chunk);
            audioChain = audioChain.then(() => audioSource.add(packet, meta)).catch(fail);
          },
          error: fail,
        });
        audioEncoder.configure(audio.config);
        encodeAudioBuffer(audioEncoder, buffer, audio.config.numberOfChannels);
        await audioEncoder.flush();
        audioEncoder.close();
      }
      // The audio track was declared up front; with no soundtrack it closes empty.
      audioSource?.close();
      videoSource.close();
      await Promise.all([videoChain, audioChain]);
      throwIfFailed();
      await output.finalize();
      const result = (output.target as BufferTarget).buffer;
      if (!result) throw new Error('MP4 muxer produced no file');
      return result;
    },
    async cancel() {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
      await output.cancel().catch(() => undefined);
    },
  };
}

/** Feed an AudioBuffer to the encoder as planar float AudioData, in order. */
function encodeAudioBuffer(encoder: AudioEncoder, buffer: AudioBuffer, channels: number): void {
  const { sampleRate, length } = buffer;
  const sources = Array.from({ length: channels }, (_, c) => buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)));
  for (let start = 0; start < length; start += AUDIO_CHUNK_FRAMES) {
    const frames = Math.min(AUDIO_CHUNK_FRAMES, length - start);
    const planar = new Float32Array(frames * channels);
    for (let c = 0; c < channels; c += 1) planar.set(sources[c].subarray(start, start + frames), c * frames);
    const data = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: frames,
      numberOfChannels: channels,
      timestamp: Math.round((start / sampleRate) * 1e6),
      data: planar,
    });
    encoder.encode(data);
    data.close();
  }
}
