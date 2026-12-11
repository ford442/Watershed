/**
 * programCount — the node renderer's live GPU programs, as one list (#555 A.3).
 *
 * The shader warm-up and its first-3-s report count programs. The node
 * renderer's unit is the *pipeline* (`Pipelines.caches`, one per
 * vertex/fragment pair and render state — and on the WebGL2 backend exactly one
 * linked program each), which three keeps on a private field. Its public
 * `info.memory.programs` counts shader *stages* instead, which does not match a
 * link, so it is not used.
 *
 * The read is defensive: a three bump that moves the field returns null, and
 * the callers report "not listed" rather than a wrong count.
 */

interface NodeRendererShape {
  isWebGPURenderer?: boolean;
  _pipelines?: { caches?: unknown } | null;
}

/** What `liveProgramLabel` reads off an entry. */
interface ProgramLike {
  /** A pipeline's key. */
  cacheKey?: string;
  name?: string;
  vertexProgram?: { name?: string };
  fragmentProgram?: { name?: string };
  computeProgram?: { name?: string };
}

/**
 * The renderer's live pipelines, or null where they are not readable — the
 * renderer before `init()`, or a three version whose internals moved. Entries
 * are the renderer's own objects, so two reads can be diffed by identity.
 */
export function liveProgramList(renderer: unknown): readonly object[] | null {
  if (!renderer || typeof renderer !== 'object') return null;
  if ((renderer as NodeRendererShape).isWebGPURenderer !== true) return null;
  const caches = (renderer as NodeRendererShape)._pipelines?.caches;
  return caches instanceof Map ? [...caches.values()] : null;
}

/**
 * `liveProgramList(renderer).length`, or null where the list is not readable.
 * Reads the map's size: no array is built, so the F3 panel can sample it (#620 A.3).
 */
export function liveProgramCount(renderer: unknown): number | null {
  if (!renderer || typeof renderer !== 'object') return null;
  if ((renderer as NodeRendererShape).isWebGPURenderer !== true) return null;
  const caches = (renderer as NodeRendererShape)._pipelines?.caches;
  return caches instanceof Map ? caches.size : null;
}

/** A short label for a `?debug=1` listing: the program's name, else its key's head. */
export function liveProgramLabel(entry: object): string {
  const p = entry as ProgramLike;
  const stages = p.computeProgram?.name ?? [p.vertexProgram?.name, p.fragmentProgram?.name].filter(Boolean).join('+');
  return p.name || stages || (p.cacheKey ?? '?').slice(0, 48);
}
