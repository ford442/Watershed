import { lazyComponent } from '../../utils/lazyComponent';

// The end-of-run summary only mounts on a wipeout / finish; the HUD preloads it at idle.
export const RunResultsChunk = lazyComponent(() => import('../RunResultsPanel'));
export const RunResultsPanel = RunResultsChunk.Component;
// Captions (#558 C.3) are their own chunk, fetched only once the player turns them on.
export const CaptionLayer = lazyComponent(() => import('../CaptionLayer')).Component;
// The hazard banner (#578 A) is its own chunk, fetched only while a hazard is up.
export const HazardBanner = lazyComponent(() => import('../HazardBanner')).Component;
// The raft's mode line and swim meters (#624 C) are their own chunk, fetched on a raft run.
export const RaftModeHud = lazyComponent(() => import('./RaftModeHud')).Component;
// The read-the-water chip (#659 C.3) is fetched only with that assist on.
export const WaterReadingHud = lazyComponent(() => import('./WaterReadingHud')).Component;
// The coach's prompt channel (ui/coach): the lesson that is up, or a tip.
export const CoachHud = lazyComponent(() => import('../../ui/coach/CoachHud')).Component;
// The journey-complete card (#620 D.1: off the entry) mounts once per finished map; preloaded with the results.
// The forecast strip and hydro board (#624: off the entry, which the raft's capsize / swim and the
// tide grew); the experience preloads it on mount, long before a run's first frame.
export const ForecastHudChunk = lazyComponent(() => import('../ForecastHUD'));
export const ForecastHUD = ForecastHudChunk.Component;
export const JourneyCompleteChunk = lazyComponent(() => import('./JourneyCompleteOverlay'));
export const JourneyCompleteOverlay = JourneyCompleteChunk.Component;
// An expedition's HUD, what a wipeout on it cost, and its results (#684): one chunk, for that mode only.
export const ExpeditionOverlay = lazyComponent(() => import('../../ui/expedition/ExpeditionOverlay')).Component;
