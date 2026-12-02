/**
 * RunContext.ts — one run's sim, events and input, as a value (#593 B.1).
 *
 * `runScope.ts` holds the mechanism (a `Run` is a set of slots; modules declare
 * theirs). This is the typed face of the three a host wires by hand: the run's
 * `SimCore` (clock, stream, system list), its event bus and its input hub. The
 * rest of a run's state — water, segment frames, session, score, recorders,
 * the game store — lives in the slots those modules declare, listed in
 * docs/reference/RUN_CONTEXT.md.
 *
 *   const ctx = createRunContext('headless:meander');
 *   withRun(ctx.run, () => { ctx.sim.register(…); ctx.events.on(…); });
 *   disposeRunContext(ctx); // the run's slots are gone: nothing leaks into the next
 *
 * The page holds one (`getBrowserRunContext()`); a headless harness holds N.
 */
import { runSimCore, type SimCore } from './SimCore';
import { createRun, disposeRun, getBrowserRun, type Run } from './runScope';
import { runEvents, type GameEventBus } from '../../systems/events/GameEvents';
import { runInputHub, type InputHub } from '../../input/InputHub';

export interface RunContext {
  /** The slots every per-run module reads (enter it with `withRun` / `enterRun`). */
  readonly run: Run;
  /** The run's fixed-step clock and system registry. */
  readonly sim: SimCore;
  /** The run's event bus: its listeners hear only this run. */
  readonly events: GameEventBus;
  /** The run's input hub: its sources drive only this run. */
  readonly input: InputHub;
}

/** The typed view of `run` (its sim, events and input are made on first use). */
export function runContextOf(run: Run): RunContext {
  return {
    run,
    sim: runSimCore(run),
    events: runEvents(run),
    input: runInputHub(run),
  };
}

/** A new run and its context. Nothing is entered. */
export function createRunContext(label = 'run'): RunContext {
  return runContextOf(createRun(label));
}

/** The page's run. */
export function getBrowserRunContext(): RunContext {
  return runContextOf(getBrowserRun());
}

/** Drop the run: every slot it made is disposed (input sources included). */
export function disposeRunContext(ctx: RunContext): void {
  disposeRun(ctx.run);
}
