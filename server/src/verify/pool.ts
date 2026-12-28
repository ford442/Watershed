/**
 * pool.ts — verifications on `worker_threads`, each with a CPU allowance (#660 B).
 *
 * The `pnpm campaign` pattern (a thread per slot), with two differences that come from running
 * strangers' files: every job gets a thread of its own, on the bundle of the build it names, and
 * every thread is metered. The allowance is CPU time, not wall time, so a busy machine makes an
 * honest run wait rather than fail: ~5× the run's own length (a run re-simulates some 15–20 times
 * faster than it was played), never under a floor that covers loading the bundle and building the
 * river. Until the worker has said how many steps it is about to run, the floor is the allowance.
 */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import type { VerifierJob, VerifierMessage, VerifierResult } from './protocol.ts';

export class VerificationTimeout extends Error {
  readonly cpuMs: number;
  constructor(cpuMs: number, limitMs: number) {
    super(`verification stopped at ${Math.round(cpuMs)} ms of CPU (allowance ${Math.round(limitMs)} ms)`);
    this.name = 'VerificationTimeout';
    this.cpuMs = cpuMs;
  }
}

export interface PoolOptions {
  /** Verifications at once. */
  size?: number;
  /** CPU allowed per second of simulated run. */
  cpuPerSimSec?: number;
  /** The least a job is allowed, ms of CPU. */
  floorMs?: number;
  /** Wall time a job may take, as a multiple of its CPU allowance: past it the thread is stuck, not slow. */
  wallFactor?: number;
  pollMs?: number;
}

export interface JobOutcome {
  result: VerifierResult;
  cpuMs: number;
  wallMs: number;
}

const SIM_HZ = 60;
/** Heap for one verification; the WASM memories (a few tens of MB) are outside it. */
const WORKER_HEAP_MB = 512;

type Pending = { bundle: URL; job: VerifierJob; done: (o: JobOutcome) => void; fail: (e: unknown) => void };

export class VerifierPool {
  readonly size: number;
  private readonly cpuPerSimSec: number;
  private readonly floorMs: number;
  private readonly wallFactor: number;
  private readonly pollMs: number;
  private readonly waiting: Pending[] = [];
  private readonly live = new Set<Worker>();
  private closed = false;

  constructor(options: PoolOptions = {}) {
    // One core stays with the HTTP loop.
    this.size = Math.max(1, options.size ?? availableParallelism() - 1);
    this.cpuPerSimSec = options.cpuPerSimSec ?? 5;
    this.floorMs = options.floorMs ?? 15_000;
    this.wallFactor = options.wallFactor ?? 4;
    this.pollMs = options.pollMs ?? 500;
  }

  get busy(): number {
    return this.live.size;
  }

  /** Run `job` on the bundle at `bundle`; rejects with VerificationTimeout past its allowance. */
  run(bundle: URL, job: VerifierJob): Promise<JobOutcome> {
    if (this.closed) return Promise.reject(new Error('the verifier pool is closed'));
    return new Promise((done, fail) => {
      this.waiting.push({ bundle, job, done, fail });
      this.pump();
    });
  }

  /** Stop every running verification and refuse the waiting ones. */
  async close(): Promise<void> {
    this.closed = true;
    for (const p of this.waiting.splice(0)) p.fail(new Error('the verifier pool is closed'));
    await Promise.all([...this.live].map((w) => w.terminate()));
  }

  private pump(): void {
    while (!this.closed && this.live.size < this.size) {
      const next = this.waiting.shift();
      if (!next) return;
      this.start(next);
    }
  }

  private start({ bundle, job, done, fail }: Pending): void {
    const started = performance.now();
    const worker = new Worker(bundle, {
      workerData: job,
      // A verifier reads its own directory and nothing else: no arguments, no environment.
      env: {},
      argv: [],
      resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
    });
    this.live.add(worker);
    let allowanceMs = this.floorMs;
    let cpuMs = 0;
    let settled = false;
    let answer: { result: VerifierResult } | null = null;

    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearInterval(meter);
      void worker.terminate().finally(() => {
        this.live.delete(worker);
        this.pump();
      });
      finish();
    };
    const report = (): void => {
      const found = answer;
      if (found) settle(() => done({ ...found, cpuMs, wallMs: performance.now() - started }));
    };
    const readCpu = async (): Promise<void> => {
      const { user, system } = await worker.cpuUsage();
      cpuMs = (user + system) / 1000;
    };
    const meter = setInterval(() => {
      const wallMs = performance.now() - started;
      readCpu().then(
        () => {
          if (cpuMs > allowanceMs) settle(() => fail(new VerificationTimeout(cpuMs, allowanceMs)));
        },
        // The thread is on its way out: its message, error or exit settles the job.
        () => undefined,
      );
      if (wallMs > allowanceMs * this.wallFactor) settle(() => fail(new VerificationTimeout(cpuMs, allowanceMs)));
    }, this.pollMs);

    worker.on('message', (message: VerifierMessage) => {
      switch (message.type) {
        case 'steps':
          allowanceMs = Math.max(this.floorMs, (message.steps / SIM_HZ) * 1000 * this.cpuPerSimSec);
          return;
        case 'result':
          answer = { result: message.result };
          // The last poll may be half a second old: ask once more before the thread goes.
          if (!settled) readCpu().then(report, report);
          return;
        case 'error':
          settle(() => fail(new Error(message.message)));
      }
    });
    worker.once('error', (error) => settle(() => fail(error)));
    // A thread with nothing left to do may be gone before it has said what it cost: its answer stands.
    worker.once('exit', (code) => (answer ? report() : settle(() => fail(new Error(`the verifier exited (${code}) without an answer`)))));
  }
}
