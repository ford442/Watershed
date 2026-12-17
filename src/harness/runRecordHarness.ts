/**
 * runRecordHarness.ts — the `?screenshot=1` harness's run record (#642 A).
 *
 * Installs the recorder (systems/runRecord/RunRecorder.ts) into the run's tap and writes the
 * live run as `.wsrun` text for `__watershedScreenshot.getRunRecord()`. Its own lazy chunk:
 * screenshotApi.ts fetches it as that chunk loads (as the world mounts, before the run's first
 * step), and the precache leaves it out (PRECACHE_OPT_IN), so a player's page never
 * loads the recorder or the codec. It claims the committed SIM_FINGERPRINT rather than hashing the
 * gameplay tables (runRecordFile.ts).
 *
 * The recorder arms itself only on the fixed clock (`?input=script:` / `?replay=`): a
 * real-time `?screenshot=1` page installs it and records nothing (RUN_RECORD.md).
 */
import { currentRunRecordFile } from '../experience/runRecordFile';
import { SIM_FINGERPRINT } from '../experience/simFingerprint.generated';
import { installRunRecorder } from '../systems/runRecord/RunRecorder';
import { exportWsRunToJson } from '../systems/runRecord/wsrunFile';

export { installRunRecorder };

/** The active run's `.wsrun` text, or null when it records none. */
export function runRecordText(commitEvery: number, pose: { x: number; y: number; z: number } | null): string | null {
  const file = currentRunRecordFile({ commitEvery, pose, sim: SIM_FINGERPRINT });
  return file ? exportWsRunToJson(file) : null;
}
