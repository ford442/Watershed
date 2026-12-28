/**
 * UserRiverPanel — the StartMenu's "Your rivers": load a `.wsriver` (file,
 * drop or paste — a pasted `#river=` link works too), play or edit one the
 * River Workshop saved, and offer a river shared as a link (`#river=` in the
 * page's fragment, River Workshop D) on a preview card: Play / Open in Workshop.
 *
 * Loaded lazily by the StartMenu: it carries the level validator
 * (userRiverImport.ts), which must stay out of the entry chunk.
 */
import React, { Suspense, useMemo, useRef, useState } from 'react';
import {
  RIVER_FILE_ACCEPT,
  importRiverFile,
  listSavedRivers,
  openSharedRiver,
  parseRiverText,
  parseSharedRiver,
  rememberRiver,
  type SharedRiver,
} from '../systems/map/userRiverImport';
import type { UserRiver } from '../systems/map/userRiverSession';
import type { LevelData } from '../systems/map/MapSystem.types';
import { riverShareFragment } from '../systems/map/riverShare';
import type { VehicleKind } from '../vehicles/vehicleKind';
import { leagueChunks } from '../ui/league/leagueChunks';
import { raceRiver } from '../ui/league/leagueStarts';
import type { StartRun } from '../ui/useGamePhase';
import { RiverPreviewCard } from './RiverPreviewCard';
import { useT } from '../i18n/useT';
import { registerEnglish } from '../i18n/i18n';
import { userRivers } from '../i18n/en/lazy/userRivers';

// This chunk's English rides with it, not the entry (#566).
registerEnglish(userRivers);

interface UserRiverPanelProps {
  bootReady: boolean;
  onPlay: (river: UserRiver) => void;
  /** Open a river in the River Workshop (absent: no Edit buttons). */
  onOpenInWorkshop?: ((level: LevelData) => void) | undefined;
  /** How a league run on a saved river starts (#660 C), in a build that has a league. */
  race?: { onStart: StartRun; launchHour: number; vehicle: VehicleKind | null };
}

type SharedState = { shared: SharedRiver; error?: undefined } | { shared?: undefined; error: string } | null;

/** The page's `#river=` link, decoded and validated once per mount. */
function readSharedRiver(): SharedState {
  try {
    const shared = openSharedRiver();
    return shared && { shared };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

/** A pasted share link (or bare payload) → its payload; null when the text is JSON. */
function pastedLinkPayload(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return null;
  const at = trimmed.indexOf('#');
  return riverShareFragment(at >= 0 ? trimmed.slice(at) : `river=${trimmed}`);
}

function errorMessage(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  // The validator's message opens with a registry tag meant for the console.
  return text.replace(/^\[MAP_REGISTRY\]\s*/, '');
}

export default function UserRiverPanel({ bootReady, onPlay, onOpenInWorkshop, race }: UserRiverPanelProps) {
  const t = useT();
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const saved = useMemo(() => listSavedRivers(), []);
  const shared = useMemo(() => readSharedRiver(), []);
  /** A loaded file that came with a picture or a Verify stamp: shown first, like a link. */
  const [loaded, setLoaded] = useState<SharedRiver | null>(null);
  const offered = loaded ?? shared?.shared;

  const play = (river: UserRiver) => {
    setError(null);
    rememberRiver(river);
    onPlay(river);
  };

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const next = await importRiverFile(file);
      if (next.extras.thumb || next.extras.verified) {
        setError(null);
        setLoaded(next);
      } else play(next.river);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const loadPaste = () => {
    try {
      const payload = pastedLinkPayload(pasteText);
      play(payload ? parseSharedRiver(payload) : parseRiverText(pasteText, 'pasted-river'));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div
      className="start-menu-map-select user-river-panel"
      aria-label={t('menu.rivers.aria')}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (bootReady) void loadFile(e.dataTransfer.files?.[0]);
      }}
    >
      <div className="start-menu-map-select-label">{t('menu.rivers')}</div>
      {offered && <RiverPreviewCard shared={offered} bootReady={bootReady} onPlay={play} {...(onOpenInWorkshop ? { onOpenInWorkshop } : {})} />}
      {shared?.error && (
        <p className="user-river-error" role="alert">
          {t('menu.rivers.sharedError', { error: shared.error })}
        </p>
      )}
      <div className="start-menu-mode-row">
        <button
          type="button"
          className="start-menu-mode-option"
          disabled={!bootReady}
          onClick={() => fileRef.current?.click()}
        >
          {t('menu.rivers.load')}
        </button>
        <button
          type="button"
          className={`start-menu-mode-option ${pasteOpen ? 'active' : ''}`}
          aria-expanded={pasteOpen}
          onClick={() => setPasteOpen((open) => !open)}
        >
          {t('menu.rivers.paste')}
        </button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept={RIVER_FILE_ACCEPT}
        hidden
        data-testid="user-river-file"
        onChange={(e) => {
          void loadFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {pasteOpen && (
        <div className="user-river-paste">
          <textarea
            className="user-river-paste-text"
            aria-label={t('menu.rivers.pasteAria')}
            placeholder={t('menu.rivers.pastePlaceholder')}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={4}
          />
          <button
            type="button"
            className="start-menu-mode-option"
            disabled={!bootReady || pasteText.trim() === ''}
            onClick={loadPaste}
          >
            {t('menu.rivers.playPasted')}
          </button>
        </div>
      )}
      {error && (
        <p className="user-river-error" role="alert">
          {error}
        </p>
      )}
      {saved.map((river) => (
        <div key={river.id} className="start-menu-mode-row">
          <button
            type="button"
            className="start-menu-map-option"
            disabled={!bootReady}
            onClick={() => play(river)}
          >
            <div className="start-menu-map-option-main">
              <span className="start-menu-map-option-title">{river.label}</span>
              <span className="start-menu-map-option-meta">
                {t('menu.rivers.meta', { count: river.level.segments.length, hash: river.hash })}
              </span>
            </div>
          </button>
          {onOpenInWorkshop && (
            <button
              type="button"
              className="start-menu-mode-option"
              aria-label={t('menu.rivers.editAria', { name: river.label })}
              onClick={() => onOpenInWorkshop(river.level)}
            >
              {t('menu.rivers.edit')}
            </button>
          )}
          {leagueChunks && race && (
            <Suspense fallback={null}>
              <leagueChunks.RaceButton.Component
                className="start-menu-mode-option"
                disabled={!bootReady}
                river={river.label}
                onRace={() => raceRiver(race.onStart, river, race.launchHour, race.vehicle)}
              />
            </Suspense>
          )}
        </div>
      ))}
      <p className="start-menu-map-hint">
        {t('menu.rivers.hint')}
      </p>
    </div>
  );
}
