/// <reference lib="webworker" />
/**
 * simWorker — the one WASM instance that steps the SWE field off the main
 * thread (#455 Phase A). Commands that arrive while the module loads are
 * queued and replayed in order; a load failure answers with a fatal ERROR so
 * the main thread falls back to the main-thread stepper instead of waiting.
 */
import { getWorkerWasm, peekWorkerWasm, peekWorkerWasmInitError } from './workerWasm';
import { createSimWorkerCore, type SimWorkerCore } from './simWorkerCore';
import type { SimWorkerCommand, SimWorkerResponse } from './simWorkerProtocol';
import type { SimThreadRealm, SimThreadReply } from './thread/simThreadProtocol';
import { withTrapFunction } from '../systems/water/wasmTrap';
import { traceEnd, traceName, traceStart } from '../debug/trace/traceProbe';

const ctx = self as DedicatedWorkerGlobalScope;

// run-state: session — worker-local: the worker is its page's, one run in shape
let core: SimWorkerCore | null = null;
// run-state: session — worker-local boot
let booting = false;
// run-state: session — worker-local boot queue
const queued: SimWorkerCommand[] = [];

const post = (response: SimWorkerResponse, transfer: Transferable[] = []) => {
  ctx.postMessage(response, transfer);
};

/** One trace span per command (#559 D): STEP, BUILD_TILE, FORCES, … interned on first use. */
// run-state: session — worker-local trace names
const commandSpans = new Map<string, number>();
const commandSpan = (type: string): number => {
  let id = commandSpans.get(type);
  if (id === undefined) {
    id = traceName(type);
    commandSpans.set(type, id);
  }
  return id;
};

const run = (command: SimWorkerCommand) => {
  const traced = traceStart();
  try {
    core!.handle(command);
  } catch (error) {
    // A trap names its function (wasmTrap.ts, #502) so the HUD row can show it.
    const named = withTrapFunction(error);
    post({ type: 'ERROR', error: named instanceof Error ? named.message : String(named), fatal: true });
  }
  if (traced > 0) traceEnd(commandSpan(command.type), traced);
};

const boot = async (init: Extract<SimWorkerCommand, { type: 'INIT' }> | undefined) => {
  const assets = init?.assets;
  const wasm = init && assets
    ? await getWorkerWasm(
        '[sim worker] native init failed; SWE falls back to the main thread',
        (path) => (path.endsWith('.wasm') ? assets.wasm : assets.glue),
        init.timeoutMs,
        { trapTest: init.trapTest, ...(init.wasmBytes ? { wasmBytes: new Uint8Array(init.wasmBytes) } : {}) },
      )
    : null;
  if (!wasm) {
    queued.length = 0;
    const cause = peekWorkerWasmInitError();
    post({
      type: 'ERROR',
      error: `watershed_native failed to load in the sim worker${cause ? `: ${cause}` : ''}`,
      fatal: true,
    });
    return;
  }
  core = createSimWorkerCore(wasm, post);
  for (const command of queued.splice(0)) run(command);
};

ctx.addEventListener('message', (event: MessageEvent<SimWorkerCommand>) => {
  if (event.data.type === 'TRACE_CONNECT') {
    const { port } = event.data;
    void import('../debug/trace/traceWorkerSide').then((m) => m.attachWorkerTrace(port));
    return;
  }
  if (event.data.type === 'SIM_THREAD_CONNECT') {
    // `?simThread=1` (#661 A). The page sends it after READY, so the module is there. The host is
    // a bundle of its own, named by the page: an `import('./…')` here would keep every export it
    // uses of this worker's modules in the chunk each player loads (+15 kB).
    const { port, hostUrl } = event.data;
    void import(/* @vite-ignore */ hostUrl)
      .then(async () => (globalThis as SimThreadRealm).serveSimThread!(port, await peekWorkerWasm()))
      .catch((error: unknown) => port.postMessage({ type: 'ERROR', error: String(error) } satisfies SimThreadReply));
    return;
  }
  if (core) {
    run(event.data);
    return;
  }
  queued.push(event.data);
  if (!booting) {
    booting = true;
    // The proxy's first message is INIT; it carries where public/ lives and
    // the page's init deadline.
    void boot(event.data.type === 'INIT' ? event.data : undefined);
  }
});
