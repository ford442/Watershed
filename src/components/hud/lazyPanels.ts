import { lazyComponent } from '../../utils/lazyComponent';

// The end-of-run summary only mounts on a wipeout / finish; the HUD preloads it at idle.
export const RunResultsChunk = lazyComponent(() => import('../RunResultsPanel'));
export const RunResultsPanel = RunResultsChunk.Component;
// Captions (#558 C.3) are their own chunk, fetched only once the player turns them on.
export const CaptionLayer = lazyComponent(() => import('../CaptionLayer')).Component;
// The hazard banner (#578 A) is its own chunk, fetched only while a hazard is up.
export const HazardBanner = lazyComponent(() => import('../HazardBanner')).Component;
