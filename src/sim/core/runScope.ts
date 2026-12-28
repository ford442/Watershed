/**
 * runScope.ts — per-run state as a value (#593 B).
 *
 * A `Run` is one run's state: an id, a label and one slot per piece of state a
 * module declared with `defineRunState`. A module that used to keep its run
 * state in module-level `let`s (the segment flow, the split recorder, the run
 * session …) declares a slot instead and reads it through the accessor:
 *
 *   const flow = defineRunState('segment-flow', () => ({ speed: 1, slipperiness: 0 }));
 *   export const getSegmentFlowSpeed = () => flow().speed;
 *
 * The accessor resolves the slot on the *active* run (or on the run it is
 * handed), creating the value on first use. So two runs are two sets of
 * values, and "reset the world" is "drop the run": nothing the last run left
 * in a module can leak into the next.
 *
 * Which run is active:
 *   - the browser holds one, `getBrowserRun()`, created on first use. Nothing
 *     in the page enters another, so the page reads exactly the state it did
 *     when the state was module-level;
 *   - a headless run (sim/headless/) enters its own run while it is built and
 *     while it steps (`enterRun` / `withRun`), so N runs interleave in one
 *     process, each reading only its own slots;
 *   - a test that needs a clean run calls `freshRun()` (it replaces the
 *     `*ForTests` resets the modules used to export).
 *
 * The active run is the one piece of ambient state here, and it is switched
 * only at those seams. A system SimCore steps also gets its run explicitly
 * (`ctx.run`, `SimSystem.attach(run)`); every accessor takes one too.
 *
 * Leaf module: imports nothing, so any layer may depend on it.
 */

/** One run's state. A value: create as many as you like; drop one with `disposeRun`. */
export interface Run {
  readonly id: number;
  /** What the run is for, in logs and errors ('browser', 'headless:meander', 'test'). */
  readonly label: string;
  /** Slot values by slot index (`undefined` until first read). */
  readonly slots: unknown[];
  /** Set by `disposeRun`; a disposed run's slots are gone and reading one throws. */
  disposed: boolean;
}

/** A slot's accessor: the value on `run` (default: the active run), created on first read. */
export interface RunState<T extends object> {
  (run?: Run): T;
  /** The slot's name (RUN_CONTEXT.md lists every one). */
  readonly slotName: string;
  /** The value if the run already made it, without creating it. */
  peek(run?: Run): T | undefined;
}

interface SlotDef {
  readonly name: string;
  readonly create: (run: Run) => object;
  readonly dispose?: ((value: never, run: Run) => void) | undefined;
}

// run-state: session — the slot registry is module definitions, the same for every run.
const slotDefs: SlotDef[] = [];
// run-state: session — which run module accessors resolve against (the seam this file exists for).
let current: Run | null = null;
// run-state: session — the page's run, made on first use.
let browserRun: Run | null = null;
// run-state: session — run ids are unique per process.
let nextRunId = 1;
// run-state: session — a count of runs alive, for the restart diagnostic
let liveRuns = 0;
// run-state: session — who on the page follows its run (RunStoreBridge)
const replacedListeners = new Set<(run: Run) => void>();

/** A new, empty run. Nothing is entered: pass it to `enterRun` / `withRun`. */
export function createRun(label = 'run'): Run {
  liveRuns += 1;
  const id = nextRunId;
  nextRunId += 1;
  return { id, label, slots: [], disposed: false };
}

/** Runs created and not yet disposed (restart diagnostics: a restart must not grow it). */
export function liveRunCount(): number {
  return liveRuns;
}

/** The page's run (one per process; the default active run). */
export function getBrowserRun(): Run {
  browserRun ??= createRun('browser');
  return browserRun;
}

/** Dispose the page's run and make its replacement; whoever follows the run is told. */
export function replaceBrowserRun(): Run {
  disposeRun(getBrowserRun());
  const next = getBrowserRun();
  for (const listener of [...replacedListeners]) listener(next);
  return next;
}

/** Called with the new run each time the page's run (or a test's, `freshRun`) is replaced. */
export function onRunReplaced(listener: (run: Run) => void): () => void {
  replacedListeners.add(listener);
  return () => {
    replacedListeners.delete(listener);
  };
}

/** The run module accessors resolve against right now. */
export function activeRun(): Run {
  return current ?? getBrowserRun();
}

/** Make `run` the active run; returns the run that was active, for restoring. */
export function enterRun(run: Run): Run {
  if (run.disposed) throw new Error(`[runScope] run ${run.id} (${run.label}) is disposed`);
  const previous = activeRun();
  current = run;
  return previous;
}

/** Run `fn` with `run` active, then put the previous run back (also on a throw). */
export function withRun<R>(run: Run, fn: () => R): R {
  const previous = enterRun(run);
  try {
    return fn();
  } finally {
    current = previous;
  }
}

/**
 * Drop a run: each slot it made is disposed (last declared first) and its
 * values released. If it was active, the browser run is active again.
 */
export function disposeRun(run: Run): void {
  if (run.disposed) return;
  liveRuns -= 1;
  const previous = current;
  current = run;
  try {
    for (let i = slotDefs.length - 1; i >= 0; i -= 1) {
      const value = run.slots[i];
      if (value === undefined) continue;
      slotDefs[i]!.dispose?.(value as never, run);
    }
  } finally {
    current = previous === run ? null : previous;
  }
  run.slots.length = 0;
  run.disposed = true;
  if (browserRun === run) browserRun = null;
}

/**
 * Drop the active run and enter a new one (tests: what a `*ForTests` reset
 * used to do, by construction). Returns the new run.
 */
export function freshRun(label = 'test'): Run {
  disposeRun(activeRun());
  const run = createRun(label);
  current = run;
  for (const listener of [...replacedListeners]) listener(run);
  return run;
}

/**
 * Declare a piece of per-run state. `create` makes the run's value on first
 * read (it may read other slots of the same run); `dispose` releases it when
 * the run is dropped. Call at module scope, once per slot.
 */
export function defineRunState<T extends object>(
  name: string,
  create: (run: Run) => T,
  dispose?: (value: T, run: Run) => void,
): RunState<T> {
  const index = slotDefs.length;
  slotDefs.push({ name, create, dispose: dispose as SlotDef['dispose'] });
  const read = (run: Run = activeRun()): T => {
    const value = run.slots[index];
    if (value !== undefined) return value as T;
    if (run.disposed) throw new Error(`[runScope] slot "${name}" read on disposed run ${run.id} (${run.label})`);
    const made = create(run);
    run.slots[index] = made;
    return made;
  };
  const accessor = read as RunState<T>;
  Object.defineProperty(accessor, 'slotName', { value: name });
  accessor.peek = (run: Run = activeRun()) => run.slots[index] as T | undefined;
  return accessor;
}

/** Every declared slot's name, in declaration order (docs, tests). */
export function getRunStateNames(): string[] {
  return slotDefs.map((def) => def.name);
}
