/**
 * codecPick.ts — which codecs an export uses, decided by the browser's own
 * `VideoEncoder.isConfigSupported` / `AudioEncoder.isConfigSupported`.
 *
 * Video: H.264 first (it plays everywhere an MP4 does), High → Main → Baseline,
 * then AV1. VP9 is the last resort: open Chromium builds ship neither an H.264
 * nor always an AV1 encoder, and MP4 carries VP9 (players that read it are
 * fewer). Audio: AAC-LC, else Opus.
 *
 * The probe is an argument so the choice is testable without WebCodecs.
 */
import type { AudioCodec, VideoCodec } from 'mediabunny';

export interface VideoPick {
  /** The muxer's codec name. */
  codec: VideoCodec;
  config: VideoEncoderConfig;
}

export interface AudioPick {
  codec: AudioCodec;
  config: AudioEncoderConfig;
}

export type VideoProbe = (config: VideoEncoderConfig) => Promise<boolean>;
export type AudioProbe = (config: AudioEncoderConfig) => Promise<boolean>;

/** H.264 level for a frame size and rate: 4.2 covers 1080p60, 5.1 1440p60, 5.2 above. */
function avcLevelHex(width: number, height: number, fps: number): string {
  const macroblocksPerSec = Math.ceil(width / 16) * Math.ceil(height / 16) * fps;
  if (macroblocksPerSec <= 522_240) return '2A'; // 4.2
  if (macroblocksPerSec <= 983_040) return '33'; // 5.1
  return '34'; // 5.2
}

/** AV1 seq_level_idx: 4.1 (09) to 1080p60, 5.1 (13) to 2160p60. */
function av1Level(width: number, height: number, fps: number): string {
  return width * height * fps <= 2_073_600 * 60 ? '09' : '13';
}

/** A bitrate that keeps a fast river (foam, spray) clean: ~0.12 bits per pixel per frame for H.264. */
export function videoBitrate(codec: VideoCodec, width: number, height: number, fps: number): number {
  const bitsPerPixel = codec === 'avc' ? 0.12 : 0.08;
  return Math.round(width * height * fps * bitsPerPixel);
}

/** The candidates, best first, for a frame size and rate. */
export function videoCandidates(width: number, height: number, fps: number): VideoPick[] {
  const avcLevel = avcLevelHex(width, height, fps);
  const base = { width, height, framerate: fps, latencyMode: 'quality' as const };
  const avc = (profile: string): VideoPick => ({
    codec: 'avc',
    config: { ...base, codec: `avc1.${profile}${avcLevel}`, bitrate: videoBitrate('avc', width, height, fps), avc: { format: 'avc' } },
  });
  return [
    avc('6400'), // High
    avc('4D40'), // Main
    avc('42E0'), // Constrained Baseline
    {
      codec: 'av1',
      config: { ...base, codec: `av01.0.${av1Level(width, height, fps)}M.08`, bitrate: videoBitrate('av1', width, height, fps) },
    },
    { codec: 'vp9', config: { ...base, codec: 'vp09.00.41.08', bitrate: videoBitrate('vp9', width, height, fps) } },
  ];
}

/** The first candidate the probe accepts, or null (no usable encoder). */
export async function pickVideoCodec(width: number, height: number, fps: number, probe: VideoProbe): Promise<VideoPick | null> {
  for (const candidate of videoCandidates(width, height, fps)) {
    if (await probe(candidate.config).catch(() => false)) return candidate;
  }
  return null;
}

export const AUDIO_SAMPLE_RATE = 48_000;
export const AUDIO_CHANNELS = 2;

export function audioCandidates(): AudioPick[] {
  const base = { sampleRate: AUDIO_SAMPLE_RATE, numberOfChannels: AUDIO_CHANNELS, bitrate: 192_000 };
  return [
    { codec: 'aac', config: { ...base, codec: 'mp4a.40.2' } },
    { codec: 'opus', config: { ...base, codec: 'opus' } },
  ];
}

export async function pickAudioCodec(probe: AudioProbe): Promise<AudioPick | null> {
  for (const candidate of audioCandidates()) {
    if (await probe(candidate.config).catch(() => false)) return candidate;
  }
  return null;
}

/** The browser's own probes; false where WebCodecs is missing. */
export const browserVideoProbe: VideoProbe = async (config) =>
  typeof VideoEncoder !== 'undefined' && (await VideoEncoder.isConfigSupported(config)).supported === true;

export const browserAudioProbe: AudioProbe = async (config) =>
  typeof AudioEncoder !== 'undefined' && (await AudioEncoder.isConfigSupported(config)).supported === true;
