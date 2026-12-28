/**
 * exportRun.ts — Director mode's offline render loop: the ghost's run stepped
 * at a fixed 60 Hz, independent of wall time, every frame drawn and encoded.
 *
 * Each video frame is one sim frame: `stepScripted(1)` advances the run by
 * the fixed 1/60 s through R3F's `advance()` (hub tick, SimCore, every frame
 * subscriber) and draws it from the Director camera. The drawn canvas is
 * composed into an OffscreenCanvas at the target size, which is the encoder's
 * frame — so the file is that size whatever the window does mid-export.
 *
 * Frames are stepped in bursts with no yield inside one: `BURST_FRAMES` = 60
 * matches the replay smoke's one-second `stepScripted(60)` calls from the same
 * frame 0 (the harness's `isScriptedReady`, harness/screenshotApi.ts), so work that lands between frames
 * (worker tiles, React commits) lands at the same frame boundaries as in the
 * replay, and the export's SWE checksums are the replay's. Between bursts the
 * loop waits for the encoder (wall time passes; sim time does not).
 *
 * Render scale is pinned to 1 and adaptive LOD is off (it is on every scripted
 * page: LODManager), so frame time never changes what is drawn.
 */
import { stepScripted } from '../input/scriptedRun';
import { getRecordedSplitChecksums, getRecordedSplits } from '../systems/ghost/SplitRecorder';
import { getAudioManager } from '../systems/audio/AudioSystem';
import { useSessionStore } from '../systems/session/sessionStore';
import { browserAudioProbe, browserVideoProbe, pickAudioCodec, pickVideoCodec } from './codecPick';
import { AUDIO_SAMPLE_RATE } from './codecPick';
import { createMp4Session, ENCODE_QUEUE_HIGH_WATER } from './mp4Writer';
import { AudioFrameRecorder, automateMix, renderOfflineAudio } from './offlineAudio';
import { canExportAudio, canExportVideo } from './support';
import { whenDirectorStage, type DirectorStageApi } from './directorSession';
import { DIRECTOR_FPS } from './directorTypes';

/** Frames stepped without a yield: the replay smoke's `stepScripted(60)`. */
export const BURST_FRAMES = 60;
/** A keyframe every two seconds: seekable, and small enough to scrub. */
const KEYFRAME_INTERVAL = DIRECTOR_FPS * 2;
/** Frames rendered past the ghost's last sample, so the finish is on screen. */
const TAIL_FRAMES = DIRECTOR_FPS;

export interface ExportOptions {
  width: number;
  height: number;
  audio: boolean;
  /** Stop after this many frames (a test's short export); default: the whole ghost. */
  maxFrames?: number | undefined;
  signal: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export interface ExportResult {
  mp4: ArrayBuffer;
  frames: number;
  videoCodec: string;
  audioCodec: string | null;
  /** Sound files the soundtrack had to leave out. */
  missingSounds: string[];
  /** The run's splits and SWE checksums at the end of the export (the replay smoke compares them). */
  splits: ReturnType<typeof getRecordedSplits>;
  checksums: ReturnType<typeof getRecordedSplitChecksums>;
}

export class ExportCancelled extends Error {
  constructor() {
    super('export cancelled');
    this.name = 'ExportCancelled';
  }
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Resolves once the run may take frame 0 (polls; the run loads at its own pace). */
async function whenReady(stage: DirectorStageApi, signal: AbortSignal): Promise<void> {
  while (!stage.isReady()) {
    if (signal.aborted) throw new ExportCancelled();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
}

export function exportFrameCount(durationMs: number): number {
  return Math.max(1, Math.ceil((durationMs / 1000) * DIRECTOR_FPS) + TAIL_FRAMES);
}

export async function runDirectorExport(options: ExportOptions): Promise<ExportResult> {
  const { width, height, signal } = options;
  if (!canExportVideo()) throw new Error('WebCodecs video encoding is not available in this browser');
  const stage = await whenDirectorStage();
  await whenReady(stage, signal);
  if (stage.framesStepped() > 0) {
    throw new Error('the run has already advanced; an export starts from frame 0 (restart the run)');
  }

  const video = await pickVideoCodec(width, height, DIRECTOR_FPS, browserVideoProbe);
  if (!video) throw new Error(`no video encoder for ${width}×${height} at ${DIRECTOR_FPS} fps`);
  const audio = options.audio && canExportAudio() ? await pickAudioCodec(browserAudioProbe) : null;
  const mp4 = createMp4Session(video, audio, DIRECTOR_FPS);

  const total = Math.min(exportFrameCount(stage.durationMs()), options.maxFrames ?? Infinity);
  const frameUs = 1e6 / DIRECTOR_FPS;
  const surface = new OffscreenCanvas(width, height);
  const ctx2d = surface.getContext('2d', { alpha: false });
  if (!ctx2d) throw new Error('OffscreenCanvas 2D context unavailable');
  const recorder = audio ? new AudioFrameRecorder() : null;

  let frame = 0;
  try {
    stage.beginOutput(width, height);
    stage.setRecorder(recorder);
    // Let the resize commit (post targets, reflection target) before frame 0.
    await yieldToEventLoop();
    while (frame < total) {
      const burstEnd = Math.min(frame + BURST_FRAMES, total);
      for (; frame < burstEnd; frame += 1) {
        if (stepScripted(1) !== 1) throw new Error('the scripted stepper is not available (no Canvas?)');
        ctx2d.drawImage(stage.canvas, 0, 0, width, height);
        const vf = new VideoFrame(surface, { timestamp: Math.round(frame * frameUs), duration: Math.round(frameUs) });
        try {
          mp4.encodeFrame(vf, frame % KEYFRAME_INTERVAL === 0);
        } finally {
          vf.close();
        }
      }
      options.onProgress?.(frame, total);
      await mp4.drain(ENCODE_QUEUE_HIGH_WATER);
      await yieldToEventLoop();
      if (signal.aborted) throw new ExportCancelled();
    }
  } catch (error) {
    await mp4.cancel();
    throw error;
  } finally {
    stage.setRecorder(null);
    stage.endOutput();
  }

  // The run is over; the soundtrack is rendered from what it recorded.
  let missingSounds: string[] = [];
  let soundtrack: AudioBuffer | null = null;
  if (recorder && audio) {
    const am = getAudioManager();
    const automation = automateMix(recorder, {
      fps: DIRECTOR_FPS,
      lowQuality: useSessionStore.getState().settings.quality === 'low',
      musicVolume: am?.getMusicVolume() ?? 1,
      sfxVolume: am?.getSfxVolume() ?? 1,
    });
    try {
      const rendered = await renderOfflineAudio(automation, DIRECTOR_FPS, AUDIO_SAMPLE_RATE, signal);
      soundtrack = rendered.buffer;
      missingSounds = rendered.missing;
    } catch (error) {
      if (signal.aborted) {
        await mp4.cancel();
        throw new ExportCancelled();
      }
      console.warn('[director] soundtrack render failed; the file will be silent', error);
    }
  }

  const file = await mp4.finish(soundtrack);
  return {
    mp4: file,
    frames: frame,
    videoCodec: video.config.codec,
    audioCodec: audio && soundtrack ? audio.config.codec : null,
    missingSounds,
    splits: getRecordedSplits(),
    checksums: getRecordedSplitChecksums(),
  };
}
