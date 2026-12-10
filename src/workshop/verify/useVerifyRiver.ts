/**
 * useVerifyRiver — Verify river's page side (#611 B): one worker per run
 * (verifyRiver.worker.ts), terminated with its answer; the result remembers the
 * level it ran on, so the timeline can say when the river changed since.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { resolvePublicAsset } from '../../systems/water/wasmLoader';
import type { VerifyReply, VerifyRequest, VerifyResult } from './verifyTypes';

export type VerifyState =
  | { status: 'idle' }
  | { status: 'running'; level: LevelData }
  | { status: 'done'; level: LevelData; result: VerifyResult }
  | { status: 'failed'; level: LevelData; error: string };

export interface VerifyWorkerLike {
  postMessage(message: VerifyRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<VerifyReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

const createWorker = (): VerifyWorkerLike =>
  new Worker(new URL('./verifyRiver.worker.ts', import.meta.url), { type: 'module' }) as unknown as VerifyWorkerLike;

export function useVerifyRiver(makeWorker: () => VerifyWorkerLike = createWorker) {
  const [state, setState] = useState<VerifyState>({ status: 'idle' });
  const worker = useRef<VerifyWorkerLike | null>(null);

  const stop = useCallback(() => {
    worker.current?.terminate();
    worker.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  /**
   * Run `run` (the validated river) and remember `source` (the store's draft it came from):
   * the timeline compares the draft by identity to say whether the marks still apply.
   */
  const verify = useCallback(
    (run: LevelData, source: LevelData = run) => {
      stop();
      const w = makeWorker();
      worker.current = w;
      const level = source;
      setState({ status: 'running', level });
      const settle = (next: VerifyState) => {
        if (worker.current !== w) return;
        stop();
        setState(next);
      };
      w.onmessage = (event) => {
        const reply = event.data;
        settle(reply.type === 'result' ? { status: 'done', level, result: reply.result } : { status: 'failed', level, error: reply.error });
      };
      w.onerror = (event) => settle({ status: 'failed', level, error: event.message || 'the verify worker failed to start' });
      w.postMessage({
        type: 'verify',
        level: run,
        assets: { glue: resolvePublicAsset('watershed_native.js'), wasm: resolvePublicAsset('watershed_native.wasm') },
      });
    },
    [makeWorker, stop],
  );

  const cancel = useCallback(() => {
    stop();
    setState({ status: 'idle' });
  }, [stop]);

  return { state, verify, cancel };
}
