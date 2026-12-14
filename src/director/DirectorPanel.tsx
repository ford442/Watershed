/**
 * DirectorPanel — Director mode's controls (lazy; `?director=` pages only):
 * camera, size and sound, a stepped preview, the camera rail, and the export
 * with its progress and cancel.
 *
 * The run only moves forward (a replay cannot rewind), so a preview spends it:
 * an export after one restarts the page (`autoExport`) and starts again from
 * frame 0. The export code — and mediabunny with it — is fetched on the click.
 */
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { formatPercent } from '../i18n/format';
import { mapLabel } from '../i18n/mapLabel';
import { getReplayGhostUrl, stepScripted, DIRECTOR_SAVED_GHOST } from '../input/scriptedRun';
import { loadReplayPlan } from '../input/replay';
import { formatRaceTimeMs } from '../systems/ghost/raceTimeFormat';
import { flushStore, storeSet } from '../systems/persistence/store';
import { editQuery, queryParam } from '../config/queryFlags';
import type { MapRegistryId } from '../maps/registry';
import { canExportVideo } from './support';
import { getDirectorStage } from './directorSession';
import { useDirectorStore } from './directorStore';
import { DIRECTOR_CAMERA_MODES, DIRECTOR_RESOLUTIONS, type DirectorResolution, type RailKeyframe } from './directorTypes';
import { useDirectorText } from './directorText';
import '../styles/director.css';

/** One preview frame per display frame: about real time on a 60 Hz screen. */
function usePreviewLoop(playing: boolean): void {
  useEffect(() => {
    if (!playing) return undefined;
    let raf = 0;
    const tick = () => {
      const stage = getDirectorStage();
      if (stage?.isReady()) stepScripted(1);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
}

function formatBytes(bytes: number): string {
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} kB`;
}

/** Start the run over from frame 0 (a reload; settings and rail are saved first). */
async function restartRun(): Promise<void> {
  await flushStore();
  window.location.reload();
}

async function startExport(abort: AbortController, mapId: string | null): Promise<void> {
  const store = useDirectorStore.getState();
  const { width, height } = DIRECTOR_RESOLUTIONS[store.settings.resolution];
  useDirectorStore.setState({ phase: 'exporting', progress: 0, message: null, result: null });
  try {
    const { runDirectorExport, ExportCancelled } = await import('./exportRun');
    try {
      const result = await runDirectorExport({
        width,
        height,
        audio: store.settings.audio,
        // `?directorFrames=N`: a short export (verification/director_smoke.mjs).
        maxFrames: Number(queryParam('directorFrames')) || undefined,
        signal: abort.signal,
        onProgress: (done, total) => useDirectorStore.setState({ progress: done / total }),
      });
      const blob = new Blob([result.mp4], { type: 'video/mp4' });
      useDirectorStore.setState({
        phase: 'done',
        progress: 1,
        result: {
          url: URL.createObjectURL(blob),
          bytes: blob.size,
          frames: result.frames,
          videoCodec: result.videoCodec,
          audioCodec: result.audioCodec,
          filename: `${mapId ?? 'watershed'}_director_${store.settings.resolution}.mp4`,
        },
      });
    } catch (error) {
      if (error instanceof ExportCancelled) useDirectorStore.setState({ phase: 'cancelled' });
      else throw error;
    }
  } catch (error) {
    console.error('[director] export failed', error);
    useDirectorStore.setState({ phase: 'error', message: error instanceof Error ? error.message : String(error) });
  }
}

export default function DirectorPanel() {
  const t = useDirectorText();
  const s = useDirectorStore();
  const [mapId, setMapId] = useState<MapRegistryId | null>(null);
  const [playing, setPlaying] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const supported = canExportVideo();
  usePreviewLoop(playing && s.phase !== 'exporting');

  // The ghost's map for the title; ready once the stage reports the run live.
  useEffect(() => {
    const url = getReplayGhostUrl();
    if (url) void loadReplayPlan(url).then((plan) => setMapId(plan?.mapId ?? null));
    const poll = window.setInterval(() => {
      if (useDirectorStore.getState().phase !== 'loading') return window.clearInterval(poll);
      if (getDirectorStage()?.isReady()) useDirectorStore.setState({ phase: 'ready' });
    }, 200);
    return () => window.clearInterval(poll);
  }, []);

  // A restart for an export (RESTART & EXPORT) exports as soon as the run is ready.
  useEffect(() => {
    if (s.phase !== 'ready' || !s.settings.autoExport) return;
    s.setSettings({ autoExport: false });
    if (supported) onExport();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the run first becomes ready
  }, [s.phase]);

  const onExport = () => {
    if (useDirectorStore.getState().advanced) {
      useDirectorStore.getState().setSettings({ autoExport: true });
      void restartRun();
      return;
    }
    setPlaying(false);
    const abort = new AbortController();
    abortRef.current = abort;
    void startExport(abort, mapId);
  };

  const addKeyframe = () => {
    const pose = getDirectorStage()?.currentPose();
    if (!pose) return;
    const key: RailKeyframe = {
      tMs: Math.round(useDirectorStore.getState().frameMs),
      position: [pose.position.x, pose.position.y, pose.position.z],
      target: [pose.target.x, pose.target.y, pose.target.z],
      fov: pose.fov,
    };
    s.setRail([...s.rail, key]);
  };

  const onLoadGhost = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void file.text().then(async (text) => {
      storeSet('watershed.director.ghost', text);
      await flushStore();
      editQuery((p) => p.set('director', DIRECTOR_SAVED_GHOST));
      window.location.reload();
    });
  };

  const onExit = () => {
    editQuery((p) => p.delete('director'));
    window.location.reload();
  };

  const exporting = s.phase === 'exporting';
  const busy = exporting || s.phase === 'loading';
  const duration = formatRaceTimeMs(s.durationMs);

  return (
    <aside className="director-panel" aria-label={t('title')}>
      <header className="director-panel__header">
        <h2>{t('title')}</h2>
        {mapId && <span>{t('subtitle', { map: mapLabel(mapId), duration })}</span>}
      </header>

      {s.phase === 'loading' && <p className="director-panel__note">{t('loading')}</p>}
      {s.phase === 'error' && s.message === 'ghost' && <p className="director-panel__error">{t('ghostError')}</p>}
      {!supported && <p className="director-panel__error">{t('unsupported')}</p>}

      <div className="director-panel__row">
        <label>
          {t('camera')}
          <select
            value={s.settings.mode}
            disabled={exporting}
            onChange={(e) => s.setSettings({ mode: e.target.value as typeof s.settings.mode })}
          >
            {DIRECTOR_CAMERA_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {t(`mode.${mode}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('resolution')}
          <select
            value={s.settings.resolution}
            disabled={exporting}
            onChange={(e) => s.setSettings({ resolution: e.target.value as DirectorResolution })}
          >
            {Object.keys(DIRECTOR_RESOLUTIONS).map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label className="director-panel__check">
          <input
            type="checkbox"
            checked={s.settings.audio}
            disabled={exporting}
            onChange={(e) => s.setSettings({ audio: e.target.checked })}
          />
          {t('audio')}
        </label>
      </div>

      <div className="director-panel__row">
        <button type="button" disabled={busy} onClick={() => setPlaying((p) => !p)}>
          {playing ? t('pause') : t('play')}
        </button>
        <span className="director-panel__clock">
          {t('clock', { time: formatRaceTimeMs(s.frameMs), duration })}
        </span>
      </div>
      <div className="director-panel__timeline" aria-hidden="true">
        <div style={{ width: `${s.durationMs > 0 ? Math.min(100, (s.frameMs / s.durationMs) * 100) : 0}%` }} />
        {s.rail.map((k) => (
          <i key={k.tMs} style={{ left: `${s.durationMs > 0 ? Math.min(100, (k.tMs / s.durationMs) * 100) : 0}%` }} />
        ))}
      </div>

      {s.settings.mode === 'rail' && (
        <section className="director-panel__rail">
          <h3>{t('rail')}</h3>
          <p className="director-panel__note">{t('railHint')}</p>
          <div className="director-panel__row">
            <button
              type="button"
              aria-pressed={s.freeCamera}
              disabled={exporting}
              onClick={() => useDirectorStore.setState({ freeCamera: !s.freeCamera })}
            >
              {t('freeCamera')}
            </button>
            <button type="button" disabled={busy} onClick={addKeyframe}>
              {t('addKeyframe')}
            </button>
            <button type="button" disabled={exporting || s.rail.length === 0} onClick={() => s.setRail([])}>
              {t('clearRail')}
            </button>
          </div>
          {s.rail.length === 0 ? (
            <p className="director-panel__note">{t('railEmpty')}</p>
          ) : (
            <ul>
              {s.rail.map((k) => (
                <li key={k.tMs}>
                  <span>{formatRaceTimeMs(k.tMs)}</span>
                  <button
                    type="button"
                    disabled={exporting}
                    aria-label={t('removeKeyframe', { time: formatRaceTimeMs(k.tMs) })}
                    onClick={() => s.setRail(s.rail.filter((r) => r !== k))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {exporting ? (
        <div className="director-panel__progress">
          <progress value={s.progress} max={1} />
          <span>{t('exporting', { percent: formatPercent(s.progress) })}</span>
          <button type="button" onClick={() => abortRef.current?.abort()}>
            {t('cancel')}
          </button>
        </div>
      ) : (
        <div className="director-panel__row">
          <button type="button" className="director-panel__primary" disabled={!supported || busy} onClick={onExport}>
            {s.advanced || s.phase === 'done' || s.phase === 'cancelled' ? t('restartExport') : t('export')}
          </button>
        </div>
      )}
      {s.advanced && !exporting && s.phase !== 'done' && <p className="director-panel__note">{t('restartNote')}</p>}
      {s.phase === 'cancelled' && <p className="director-panel__note">{t('cancelled')}</p>}
      {s.phase === 'error' && s.message !== 'ghost' && (
        <p className="director-panel__error">{t('failed', { reason: s.message ?? '' })}</p>
      )}
      {s.phase === 'done' && s.result && (
        <div
          className="director-panel__result"
          data-frames={s.result.frames}
          data-bytes={s.result.bytes}
          data-video-codec={s.result.videoCodec}
          data-audio-codec={s.result.audioCodec ?? ''}
        >
          <span>
            {t('done', {
              size: formatBytes(s.result.bytes),
              codec: [s.result.videoCodec, s.result.audioCodec].filter(Boolean).join(' + '),
            })}
          </span>
          <a className="director-panel__primary" href={s.result.url} download={s.result.filename}>
            {t('download')}
          </a>
        </div>
      )}

      <footer className="director-panel__row">
        <label className="director-panel__file">
          {t('loadGhost')}
          <input type="file" accept=".wsghost,application/json" disabled={exporting} onChange={onLoadGhost} />
        </label>
        <button type="button" disabled={exporting} onClick={onExit}>
          {t('exit')}
        </button>
      </footer>
    </aside>
  );
}
