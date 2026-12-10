/**
 * directorSession.ts — the handle DirectorStage (inside the Canvas) offers to
 * the export loop and the panel (outside it). One per page.
 */
import type { AudioFrameRecorder } from './offlineAudio';
import type { CameraPose } from './directorTypes';

export interface DirectorStageApi {
  /** The canvas the renderer draws into. */
  readonly canvas: HTMLCanvasElement;
  /** The run may take its first frame (the harness's `isScriptedReady`, harness/screenshotApi.ts). */
  isReady(): boolean;
  /** Frames stepped since frame 0. */
  framesStepped(): number;
  /** Ghost length, ms. */
  durationMs(): number;
  /** Pin the drawing buffer to `width × height` at DPR 1 and render scale 1; the restore is `endOutput`. */
  beginOutput(width: number, height: number): void;
  endOutput(): void;
  /** Record what the soundtrack mixes from, one sample per stepped frame (null: stop). */
  setRecorder(recorder: AudioFrameRecorder | null): void;
  /** The pose the last frame was drawn from (the gameplay camera's in `player` mode). */
  currentPose(): CameraPose;
}

let stage: DirectorStageApi | null = null;
let waiters: ((api: DirectorStageApi) => void)[] = [];

export function registerDirectorStage(api: DirectorStageApi): () => void {
  stage = api;
  const pending = waiters;
  waiters = [];
  for (const resolve of pending) resolve(api);
  return () => {
    if (stage === api) stage = null;
  };
}

export function getDirectorStage(): DirectorStageApi | null {
  return stage;
}

/** The stage, once DirectorStage has mounted. */
export function whenDirectorStage(): Promise<DirectorStageApi> {
  return stage ? Promise.resolve(stage) : new Promise((resolve) => waiters.push(resolve));
}
