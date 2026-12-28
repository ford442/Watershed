/**
 * shareWorkshopRiver.ts — a verified river out of the Workshop (#658 C / D): its link with the
 * Verify stamp and a small picture, or a `.wsriver` when it is too big for one.
 */
import type { UserRiver } from '../../systems/map/userRiverSession';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { shareRiver, type RiverVerified } from '../../systems/map/riverShare';
import { saveRiverFile, type SaveOutcome } from '../saveRiverFile';
import type { VerifyAnswer } from '../verify/useVerifyRiver';
import { captureViewport } from './ThumbnailRig';

export type ShareOutcome =
  | { kind: 'link'; url: string; thumb?: string; timeSec: number }
  | { kind: 'file'; outcome: SaveOutcome }
  /** Not verified as it is now: nothing left the Workshop. */
  | { kind: 'unverified' };

const stampOf = (answer: VerifyAnswer | null): RiverVerified | undefined =>
  answer?.result.finished && answer.result.timeSec !== null ? { hash: answer.hash, timeSec: answer.result.timeSec } : undefined;

/** Share `river`, which `answer` must be the green Verify of: the hashes are compared, not trusted. */
export async function shareWorkshopRiver(river: UserRiver, answer: VerifyAnswer | null): Promise<ShareOutcome> {
  const verified = stampOf(answer);
  if (!verified || verified.hash !== river.hash) return { kind: 'unverified' };
  const pictures = await captureViewport();
  const link = shareRiver(river.level, undefined, { verified, ...(pictures.link ? { thumb: pictures.link } : {}) });
  if (link.kind === 'link') {
    return { kind: 'link', url: link.url, timeSec: verified.timeSec, ...(pictures.file ? { thumb: pictures.file } : {}) };
  }
  return { kind: 'file', outcome: await saveRiverFile(river.level, { verified, ...(pictures.file ? { thumb: pictures.file } : {}) }) };
}

/** Save the draft as it is, finished or not; the stamp goes with it only when `answer` is this draft's. */
export async function saveWorkshopRiver(level: LevelData, answer: VerifyAnswer | null): Promise<SaveOutcome> {
  const verified = stampOf(answer);
  const { file } = await captureViewport();
  return saveRiverFile(level, { ...(verified ? { verified } : {}), ...(file ? { thumb: file } : {}) });
}
