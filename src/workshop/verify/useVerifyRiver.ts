/**
 * useVerifyRiver — Verify river's page side (#611 B, inline since #658 C): one
 * worker per run (verifyRiver.worker.ts), terminated with its answer.
 *
 * It follows the draft. Once an edit has been quiet for `VERIFY_QUIET_MS` (the
 * undo store's own idea of a finished gesture) the river is validated and run;
 * an edit in the meantime terminates the run it made stale. A result belongs to
 * a river's content hash, and the run is deterministic, so undoing back to a
 * river already verified answers at once from `verified`.
 *
 * `state` is about the draft as it is now; `last` is the newest answer, which
 * stays drawn (marked stale) while the next one is on its way.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LevelData } from '../../systems/map/MapSystem.types';
import type { UserRiver } from '../../systems/map/userRiverSession';
import { resolvePublicAsset } from '../../systems/water/wasmLoader';
import type { VerifyReply, VerifyRequest, VerifyResult } from './verifyTypes';

/** Quiet after the last edit before Verify runs. */
export const VERIFY_QUIET_MS = 1000;
/** Rivers whose answer is remembered (undo, redo, a return from a Test run). */
const REMEMBERED = 24;

export type VerifyState =
  | { status: 'idle' }
  | { status: 'running'; level: LevelData; hash: string }
  | { status: 'done'; level: LevelData; hash: string; result: VerifyResult }
  | { status: 'failed'; level: LevelData; hash: string; error: string };

export type VerifyAnswer = Extract<VerifyState, { status: 'done' }>;

export interface VerifyWorkerLike {
  postMessage(message: VerifyRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<VerifyReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

const createWorker = (): VerifyWorkerLike =>
  new Worker(new URL('./verifyRiver.worker.ts', import.meta.url), { type: 'module' }) as unknown as VerifyWorkerLike;

const verified = new Map<string, VerifyResult>();

/** Tests: forget every answer. */
export function resetVerifiedForTests(): void {
  verified.clear();
}

function remember(hash: string, result: VerifyResult): void {
  verified.delete(hash);
  verified.set(hash, result);
  if (verified.size > REMEMBERED) verified.delete(verified.keys().next().value as string);
}

/** The draft as it is now has been verified, and the novice finished it. */
export function greenVerify(state: VerifyState, level: LevelData | null): VerifyAnswer | null {
  return state.status === 'done' && state.level === level && state.result.finished ? state : null;
}

/**
 * @param level the draft
 * @param validate the draft as a playable river, or null when it is not one (no run is started)
 */
export function useVerifyRiver(
  level: LevelData | null,
  validate: (level: LevelData) => UserRiver | null,
  makeWorker: () => VerifyWorkerLike = createWorker,
) {
  const [state, setState] = useState<VerifyState>({ status: 'idle' });
  const [last, setLast] = useState<VerifyAnswer | null>(null);
  const worker = useRef<VerifyWorkerLike | null>(null);
  /** The draft the button already asked about: the timer need not ask again. */
  const asked = useRef<LevelData | null>(null);

  const stop = useCallback(() => {
    worker.current?.terminate();
    worker.current = null;
  }, []);

  const verify = useCallback(
    (source: LevelData) => {
      stop();
      asked.current = source;
      const river = validate(source);
      if (!river) {
        setState({ status: 'idle' });
        return;
      }
      const { hash } = river;
      const answer = (result: VerifyResult) => {
        const done: VerifyAnswer = { status: 'done', level: source, hash, result };
        setState(done);
        setLast(done);
      };
      const known = verified.get(hash);
      if (known) {
        answer(known);
        return;
      }
      const w = makeWorker();
      worker.current = w;
      setState({ status: 'running', level: source, hash });
      w.onmessage = (event) => {
        if (worker.current !== w) return;
        stop();
        const reply = event.data;
        if (reply.type === 'result') {
          remember(hash, reply.result);
          answer(reply.result);
        } else setState({ status: 'failed', level: source, hash, error: reply.error });
      };
      w.onerror = (event) => {
        if (worker.current !== w) return;
        stop();
        setState({ status: 'failed', level: source, hash, error: event.message || 'the verify worker failed to start' });
      };
      w.postMessage({
        type: 'verify',
        level: river.level,
        assets: { glue: resolvePublicAsset('watershed_native.js'), wasm: resolvePublicAsset('watershed_native.wasm') },
      });
    },
    [makeWorker, stop, validate],
  );

  // Each committed edit: the run it made stale goes at once, the next one starts when the edit settles.
  useEffect(() => {
    if (!level) return undefined;
    const id = setTimeout(() => {
      if (asked.current !== level) verify(level);
    }, VERIFY_QUIET_MS);
    return () => {
      clearTimeout(id);
      stop();
      asked.current = null;
      setState({ status: 'idle' });
    };
  }, [level, verify, stop]);

  return { state, last, verify };
}
