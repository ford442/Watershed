/**
 * rendererResources — what the live renderer holds, as counts (#620 A.2 / A.3).
 *
 * FrameWorkTimer puts the scene renderer in `sceneRendererSlot.ts`; the `?debug=1` F3 panel
 * (PerfCheckpointMonitor) and the harness (`window.__watershed.rendererResources`,
 * read by verification/perf_trace_smoke.mjs's resource gate) read it. Counts
 * only: nothing is allocated per read.
 */
import { liveProgramCount, liveProgramLabel, liveProgramList } from './programCount';
import { liveRenderTargetCount } from './liveRenderTargets';
import { getSceneRenderer } from './sceneRendererSlot';

export interface RendererResources {
  /** Node pipelines (`programCount.ts`); null where the renderer does not list them. */
  programs: number | null;
  textures: number;
  geometries: number;
  /** Bound and not disposed; null unless the F3 monitor installed the counter. */
  renderTargets: number | null;
}

type InfoShape = { info?: { memory?: { textures?: number; geometries?: number } } };

/** The counts for `target` (default: the scene renderer); null when there is none. */
export function readRendererResources(target: object | null = getSceneRenderer()): RendererResources | null {
  if (!target) return null;
  const memory = (target as InfoShape).info?.memory;
  return {
    programs: liveProgramCount(target),
    textures: memory?.textures ?? 0,
    geometries: memory?.geometries ?? 0,
    renderTargets: liveRenderTargetCount(),
  };
}

// run-state: session — a diagnostic number per pipeline object, for the labels
const programIds = new WeakMap<object, number>();
// run-state: session — the last number handed out
let lastProgramId = 0;

/** `name#n`: the same `n` for as long as three keeps the pipeline, a new one once it is built again. */
function identifiedLabel(entry: object): string {
  let id = programIds.get(entry);
  if (id === undefined) {
    lastProgramId += 1;
    id = lastProgramId;
    programIds.set(entry, id);
  }
  return `${liveProgramLabel(entry)}#${id}`;
}

/**
 * The live programs' labels, one per pipeline object, for a harness to say
 * which program a step compiled (`__watershed.rendererPrograms`;
 * perf_trace_smoke.mjs's preset walk). The number tells a program released and
 * compiled again from one that was kept (#668 B). Builds an array: on demand
 * only, never per frame.
 */
export function readRendererProgramLabels(target: object | null = getSceneRenderer()): string[] | null {
  return liveProgramList(target)?.map(identifiedLabel) ?? null;
}
