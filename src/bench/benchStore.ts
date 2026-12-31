/** benchStore.ts — what the benchmark's panel shows: its progress, then its report (#683 A). */
import { create } from 'zustand';
import type { BenchReport } from './benchReport';
import type { BenchStep } from './benchRun';

export interface BenchState {
  phase: 'running' | 'done' | 'error';
  step: BenchStep | null;
  report: BenchReport | null;
}

// run-state: session — one benchmark per page
export const useBenchStore = create<BenchState>(() => ({ phase: 'running', step: null, report: null }));
