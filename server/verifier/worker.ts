/**
 * worker.ts — one verification, in one thread (#660 B).
 *
 * The entry of a verifier bundle (`pnpm league:build`, server/verifier/vite.config.ts): this file
 * and everything src/sim/headless/ needs to re-simulate a run, in one directory with the two WASM
 * binaries beside it. The service starts one worker per job on the bundle of the build the job
 * names, and ends it with the job: no run's state, and nothing a hostile record managed to leave
 * behind, is there for the next one.
 *
 * Protocol (server/src/verify/protocol.ts): `workerData` is the job; the worker posts
 * `{type:'steps', steps}` once it knows what it is about to simulate, then one `{type:'result'}`
 * or `{type:'error'}`. Loaded as `{kind:'describe'}` it answers with the build's stamps.
 */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { leagueBuild, verifyLeagueRiver, verifyLeagueRun } from '../../src/sim/headless/league/leagueJob';
import { loadNativeFrom } from '../../src/sim/headless/nativeNode';
import type { VerifierJob, VerifierMessage } from '../src/verify/protocol';

const post = (message: VerifierMessage): void => parentPort?.postMessage(message);

async function work(job: VerifierJob): Promise<void> {
  if (job.kind === 'describe') {
    post({ type: 'result', result: { kind: 'describe', build: leagueBuild() } });
    return;
  }
  const native = await loadNativeFrom(dirname(fileURLToPath(import.meta.url)));
  const hooks = { native, onSteps: (steps: number) => post({ type: 'steps', steps }) };
  if (job.kind === 'run') {
    post({ type: 'result', result: { kind: 'run', ...(await verifyLeagueRun(job, hooks)) } });
  } else {
    post({ type: 'result', result: { kind: 'river', ...(await verifyLeagueRiver(job.level, hooks)) } });
  }
}

work(workerData as VerifierJob).catch((error: unknown) => {
  post({ type: 'error', message: error instanceof Error ? (error.stack ?? error.message) : String(error) });
});
