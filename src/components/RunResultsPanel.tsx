/**
 * RunResultsPanel.tsx — split table + PB/rival comparison shown inside the
 * journey-complete and wipeout overlays (GameHUD).
 *
 * `complete` reads the authoritative snapshot commitTimedFinish() left behind
 * (this run's splits diffed against the PB as it stood *before* this run —
 * see runFinish.ts for why that snapshot exists instead of a live read).
 * `wipeout` has no snapshot (a DNF never commits a PB) — it reads live
 * partial splits and the untouched, still-current PB for comparison.
 */

import { Suspense, useMemo, useState, useSyncExternalStore } from 'react';
import { getActiveMapId, getActiveRunKey, getProceduralBaseSeed } from '../utils/runContext';
import { useGameStore } from '../systems/GameState';
import { getActiveConditions } from '../systems/journey/runSession';
import { getActiveUserRiver } from '../systems/map/userRiverSession';
import type { WsGhostFile } from '../systems/ghost/ghostExport';
import { getRecordedHazardLog } from '../systems/hazards/hazardLog';
import { getRecordedVehicleEvents } from '../vehicles/vehicleModeRun';
import { getRunBest } from '../systems/persistence/PersistenceSystem';
import { getRecordedSplits } from '../systems/ghost/SplitRecorder';
import { getGhostElapsedMs, getCurrentGhostPayload } from '../systems/ghost/GhostRecorder';
import { getLastFinishSummary } from '../systems/ghost/runFinish';
import {
  buildGhostShareUrl,
  downloadGhostFile,
  exportGhostToJson,
  ghostShareFilename,
} from '../systems/ghost/ghostExport';
import { flushStore, storeSet } from '../systems/persistence/store';
import { DIRECTOR_SAVED_GHOST } from '../input/scriptedRun';
import { formatRaceTimeMs } from '../systems/ghost/raceTimeFormat';
import type { RunSplitEntry } from '../systems/ghost/ghostCodec';
import {
  fairnessFromGhostFile,
  hydroFairnessMismatch,
  hydroSplitBlame,
  shortHydroHash,
  type HydroFairnessDiff,
} from '../systems/ghost/hydroFairness';
import { currentRunFairness, hydroEventsForMap, judgeStoredRival } from '../systems/ghost/raceFairness';
import { getRunAssistBits } from '../systems/settings/accessRuntime';
import { isClockedRun, isRaceRun } from '../input/fixedClock';
import { raceRoom } from '../race/raceRoomChunk';
import { leagueChunks } from '../ui/league/leagueChunks';
import { useT } from '../i18n/useT';
import type { TFunction } from '../i18n/i18n';
import { formatFixed, formatLaunchHour } from '../i18n/format';
import { registerEnglish } from '../i18n/i18n';
import { runResults } from '../i18n/en/lazy/runResults';
import { getRunAward, subscribeRunAward } from '../systems/journey/awardRun';
import { currentStoneRunSeq } from '../systems/journey/finishStones';

// This chunk's English rides with it, not the entry (#566).
registerEnglish(runResults);

/** The River Stones this finish banked (#611); nothing until the award lands, or for a run that earns none. */
function RunStonesLine() {
  const t = useT();
  const [seq] = useState(currentStoneRunSeq);
  const banked = useSyncExternalStore(subscribeRunAward, () => getRunAward(seq), () => null);
  if (!banked || banked.award.total <= 0) return null;
  return (
    <div className="run-results-panel__stones" data-testid="results-stones" role="status">
      <span className="run-results-panel__stones-gain">
        <span aria-hidden="true">◆ </span>
        {t('results.stones', { count: banked.award.total })}
      </span>
      <span className="run-results-panel__stones-balance">{t('results.stonesBalance', { count: banked.balance })}</span>
    </div>
  );
}

interface RunResultsPanelProps {
  outcome: 'complete' | 'wipeout';
}

interface SplitRow {
  segmentIndex: number;
  tMs: number;
  deltaMs: number | null;
  tier: 'gold' | 'green' | 'red' | 'neutral';
}

function buildSplitRows(thisRun: RunSplitEntry[], reference?: RunSplitEntry[]): SplitRow[] {
  const byIndex = new Map(reference?.map((s) => [s.segmentIndex, s]) ?? []);
  return thisRun
    .slice()
    .sort((a, b) => a.segmentIndex - b.segmentIndex)
    .map((entry) => {
      const ref = byIndex.get(entry.segmentIndex);
      if (!ref) return { segmentIndex: entry.segmentIndex, tMs: entry.tMs, deltaMs: null, tier: 'neutral' as const };
      const deltaMs = entry.tMs - ref.tMs;
      const tier = deltaMs < 0 ? 'gold' : deltaMs === 0 ? 'green' : 'red';
      return { segmentIndex: entry.segmentIndex, tMs: entry.tMs, deltaMs, tier };
    });
}

const SPLIT_TIER_GLYPH: Record<SplitRow['tier'], string> = { gold: '▼', green: '=', red: '▲', neutral: '' };

function formatSignedMs(deltaMs: number): string {
  const sign = deltaMs <= 0 ? '−' : '+';
  return `${sign}${formatRaceTimeMs(Math.abs(deltaMs))}`;
}

function splitsAsText(t: TFunction, mapId: string, timeMs: number, rows: SplitRow[]): string {
  const lines = [`${mapId} — ${formatRaceTimeMs(timeMs)}`];
  for (const row of rows) {
    const delta = row.deltaMs === null ? '' : `  (${formatSignedMs(row.deltaMs)})`;
    lines.push(`  ${t('results.seg', { index: String(row.segmentIndex) })}  ${formatRaceTimeMs(row.tMs)}${delta}`);
  }
  return lines.join('\n');
}

/** One clause per differing field, joined like the rest of the panel's meta lines. */
function describeMismatch(t: TFunction, diffs: HydroFairnessDiff[], label: string): string {
  if (diffs.length === 0) return t('results.differentRiver', { label });
  return diffs
    .map((diff) => {
      switch (diff.field) {
        case 'launch':
          return t('results.mismatchLaunch', {
            self: formatLaunchHour(diff.self),
            other: formatLaunchHour(diff.other),
            label,
          });
        case 'hydro':
          return t('results.mismatchHydro', { self: diff.self, other: diff.other, label });
        case 'quality':
          return t('results.mismatchQuality', { self: diff.self, other: diff.other, label });
      }
    })
    .join(' · ');
}

export default function RunResultsPanel({ outcome }: RunResultsPanelProps) {
  const t = useT();
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied'>('idle');
  const [linkStatus, setLinkStatus] = useState<'idle' | 'copied'>('idle');
  const [challengeStatus, setChallengeStatus] = useState<'idle' | 'copied' | 'file'>('idle');

  const mapId = useMemo(() => getActiveMapId(), []);
  const runKey = useMemo(() => getActiveRunKey(mapId), [mapId]);

  const summary = outcome === 'complete' ? getLastFinishSummary() : null;
  const pb = getRunBest(runKey);
  const judgedRival = judgeStoredRival(mapId);
  const rival = judgedRival?.file;
  const rivalRefusal = judgedRival?.verdict.kind === 'refused' ? judgedRival.verdict.message : null;

  const thisRunSplits = summary?.splits ?? getRecordedSplits();
  const thisRunTimeMs = summary?.timeMs ?? (outcome === 'complete' ? getGhostElapsedMs() : null);
  const referenceSplits = outcome === 'complete' ? summary?.previousSplits : pb.splits;
  const referenceTimeMs = outcome === 'complete' ? summary?.previousBestTimeMs : pb.bestTimeMs;
  const isNewPB = outcome === 'complete' ? summary?.isNewPB ?? false : false;

  const rows = useMemo(
    () => buildSplitRows(thisRunSplits, referenceSplits),
    [thisRunSplits, referenceSplits],
  );

  const thisFairness = useMemo(() => currentRunFairness(mapId), [mapId]);

  const rivalFairness = rival ? fairnessFromGhostFile(rival) : null;
  // A refused rival gets the refusal line instead of the softer mismatch note.
  const mismatch = rivalRefusal ? null : hydroFairnessMismatch(thisFairness, rivalFairness);
  const fairnessNote = rivalRefusal
    ? t('results.rivalRefusedNote', { reason: rivalRefusal })
    : mismatch
      ? describeMismatch(t, mismatch, t('results.rivalWord'))
      : null;
  const blame = hydroSplitBlame(rows, hydroEventsForMap(mapId), thisFairness.launchHour ?? 0);
  const hydroBlame = blame
    ? t('results.splitBlame', { seconds: formatFixed(blame.seconds, 1), event: blame.eventId })
    : null;

  const assists = getRunAssistBits();
  const RaceResults = isRaceRun() && outcome === 'complete' ? raceRoom.get()?.RaceResults : undefined;

  // Finished past the last split of a respawn: the race still has its result.
  if (thisRunSplits.length === 0) return RaceResults ? <div className="run-results-panel"><RaceResults /></div> : null;

  // Enough to `?replay=` the run on its own river.
  const runMeta = () => ({
    seed: getProceduralBaseSeed(),
    vehicle: useGameStore.getState().vehicleType,
    conditions: getActiveConditions(),
    hazards: getRecordedHazardLog(),
    assists,
    vehicleEvents: getRecordedVehicleEvents(),
  });

  const handleExport = () => {
    const payload = getCurrentGhostPayload();
    if (!payload) return;
    const timeMs = thisRunTimeMs ?? getGhostElapsedMs();
    downloadGhostFile(
      mapId,
      timeMs,
      payload,
      thisRunSplits,
      ghostShareFilename(mapId, thisFairness.launchHour),
      thisFairness,
      runMeta(),
    );
  };

  // Director mode replays this run on a page of its own (`?director=saved`; the ghost
  // names its river), so the ghost is handed over through the device store, flushed
  // before the navigation. A browser without WebCodecs still previews the cameras
  // there; the Director page feature-detects the export (director/support.ts).
  const handleDirector = () => {
    const payload = getCurrentGhostPayload();
    if (!payload) return;
    const json = exportGhostToJson(
      mapId,
      thisRunTimeMs ?? getGhostElapsedMs(),
      payload,
      thisRunSplits,
      thisFairness,
      runMeta(),
    );
    storeSet('watershed.director.ghost', json);
    void flushStore().then(() => window.location.assign(`${window.location.pathname}?director=${DIRECTOR_SAVED_GHOST}`));
  };

  const handleCopyLink = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard || typeof window === 'undefined') return;
    const url = buildGhostShareUrl(window.location, mapId, thisFairness.launchHour);
    navigator.clipboard.writeText(url).then(
      () => {
        setLinkStatus('copied');
        window.setTimeout(() => setLinkStatus('idle'), 1500);
      },
      () => {},
    );
  };

  // A challenge (#578 D.2): this river, hour and weather, with this run's ghost to beat. The codec and the
  // fairness rules load on the click. A link when it fits, else the same challenge as a file.
  const handleChallenge = async () => {
    const payload = getCurrentGhostPayload();
    if (!payload) return;
    const ghost = JSON.parse(
      exportGhostToJson(mapId, thisRunTimeMs ?? getGhostElapsedMs(), payload, thisRunSplits, thisFairness, runMeta()),
    ) as WsGhostFile;
    const share = await import('../systems/challenge/challengeShare');
    const river = getActiveUserRiver();
    const challenge = share.createChallenge({
      map: mapId,
      ...(river ? { river: river.level, name: river.label } : {}),
      launchHour: thisFairness.launchHour ?? 0,
      conditions: getActiveConditions(),
      vehicle: useGameStore.getState().vehicleType,
      ghost,
    });
    const result = share.shareChallenge(challenge);
    if (result.kind === 'link' && navigator.clipboard) {
      await navigator.clipboard.writeText(result.url);
      setChallengeStatus('copied');
    } else {
      const url = URL.createObjectURL(new Blob([share.encodeChallengeFile(challenge)], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = share.challengeFileName(challenge);
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setChallengeStatus('file');
    }
    window.setTimeout(() => setChallengeStatus('idle'), 4000);
  };

  const handleCopySplits = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    const text = splitsAsText(t, mapId, thisRunTimeMs ?? 0, rows);
    navigator.clipboard.writeText(text).then(
      () => {
        setCopyStatus('copied');
        window.setTimeout(() => setCopyStatus('idle'), 1500);
      },
      () => {},
    );
  };

  return (
    <div className="run-results-panel">
      {RaceResults && <RaceResults />}
      <div className="run-results-panel__times">
        <div className="run-results-panel__time-cell">
          <div className="run-results-panel__time-label">
            {outcome === 'wipeout' ? t('results.dnfAt') : t('results.thisRun')}
          </div>
          <div className="run-results-panel__time-value">
            {thisRunTimeMs !== null
              ? formatRaceTimeMs(thisRunTimeMs)
              : formatRaceTimeMs(getGhostElapsedMs())}
          </div>
          {isNewPB && <div className="run-results-panel__pb-badge">{t('results.newPb')}</div>}
        </div>

        <div className="run-results-panel__time-cell run-results-panel__time-cell--pb">
          <div className="run-results-panel__time-label">{t('results.pb')}</div>
          <div className="run-results-panel__time-value">
            {referenceTimeMs !== undefined ? formatRaceTimeMs(referenceTimeMs) : '—'}
          </div>
        </div>

        {rival && (
          <div className="run-results-panel__time-cell run-results-panel__time-cell--rival">
            <div className="run-results-panel__time-label">{rivalRefusal ? t('results.rivalRefused') : t('results.rival')}</div>
            <div className="run-results-panel__time-value">{formatRaceTimeMs(rival.timeMs)}</div>
          </div>
        )}
      </div>

      <div className="run-results-panel__river" data-testid="run-results-river">
        {t('results.riverLine', {
          hour: formatLaunchHour(thisFairness.launchHour ?? 0),
          map: mapId.toUpperCase(),
          hash: shortHydroHash(thisFairness.hydroEventHash),
          quality: thisFairness.qualityPreset ?? '',
        })}
      </div>

      {outcome === 'complete' && <RunStonesLine />}
      {outcome === 'complete' && leagueChunks && isClockedRun() && (
        <Suspense fallback={null}>
          <leagueChunks.RunLine.Component />
        </Suspense>
      )}

      {assists !== 0 && (
        <div className="run-results-panel__assisted" data-testid="results-assisted">
          {t('results.assisted')}
        </div>
      )}

      {(fairnessNote || hydroBlame) && (
        <div className="run-results-panel__fairness">
          {fairnessNote && <div>{fairnessNote}</div>}
          {hydroBlame && <div>{hydroBlame}</div>}
        </div>
      )}

      <div className="run-results-panel__splits">
        {rows.map((row) => (
          <div
            key={row.segmentIndex}
            className={`run-results-panel__split-row run-results-panel__split-row--${row.tier}`}
          >
            <span className="run-results-panel__split-seg">
              {t('results.seg', { index: String(row.segmentIndex) })}
            </span>
            <span className="run-results-panel__split-time">{formatRaceTimeMs(row.tMs)}</span>
            <span className="run-results-panel__split-delta">
              {/* Shape as well as colour (#558 C.1): ▼ faster, = even, ▲ slower. */}
              {row.deltaMs === null ? '—' : `${SPLIT_TIER_GLYPH[row.tier]} ${formatSignedMs(row.deltaMs)}`}
            </span>
          </div>
        ))}
        {outcome === 'wipeout' && (
          <div className="run-results-panel__split-row run-results-panel__split-row--dnf">
            <span className="run-results-panel__split-seg">{t('results.dnf')}</span>
            <span className="run-results-panel__split-time run-results-panel__split-time--wide">
              {t('results.wipeoutAfter', { index: String(rows[rows.length - 1]?.segmentIndex ?? '—') })}
            </span>
          </div>
        )}
      </div>

      <div className="run-results-panel__actions">
        <button type="button" className="run-results-panel__action-btn" onClick={handleExport}>
          {t('results.export')}
        </button>
        <button type="button" className="run-results-panel__action-btn" onClick={handleCopySplits}>
          {copyStatus === 'copied' ? t('results.copied') : t('results.copySplits')}
        </button>
        {outcome === 'complete' && assists === 0 && (
          <button
            type="button"
            className="run-results-panel__action-btn"
            onClick={() => void handleChallenge().catch(() => {})}
            title={t('results.challengeTitle')}
          >
            {challengeStatus === 'copied'
              ? t('results.challengeCopied')
              : challengeStatus === 'file'
                ? t('results.challengeFile')
                : t('results.challenge')}
          </button>
        )}
        <button
          type="button"
          className="run-results-panel__action-btn"
          onClick={handleDirector}
          title={t('results.directorTitle')}
        >
          {t('results.director')}
        </button>
        <button
          type="button"
          className="run-results-panel__action-btn"
          onClick={handleCopyLink}
          title={t('results.copyLinkTitle')}
        >
          {linkStatus === 'copied' ? t('results.linkCopied') : t('results.copyLink')}
        </button>
      </div>
      {outcome === 'complete' && assists !== 0 && <p className="run-results-panel__note">{t('results.challengeAssisted')}</p>}
      {challengeStatus === 'file' && (
        <p className="run-results-panel__note" role="status">
          {t('results.challengeFileNote')}
        </p>
      )}
    </div>
  );
}
