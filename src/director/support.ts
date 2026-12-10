/**
 * support.ts — can this browser export a Director video at all?
 *
 * WebCodecs (VideoEncoder, VideoFrame, AudioEncoder) and OffscreenCanvas differ
 * between browsers, so the Director panel feature-detects rather than sniffs (the
 * results screen's DIRECTOR button only checks VideoEncoder, keeping this file in
 * the Director chunk). Which codec an export uses is codecPick.ts's question.
 */
export function canExportVideo(): boolean {
  return (
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof OfflineAudioContext !== 'undefined'
  );
}

/** Audio is optional: without AudioEncoder an export is video-only. */
export function canExportAudio(): boolean {
  return typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined';
}
