/**
 * RiverPreviewCard — a river someone shared, before it is run (#658 D): its picture, how long it
 * is, its biomes, and whether Verify finished it and in what time. Read-only: Play and Open in
 * Workshop are the only ways on, and nothing is saved until one of them is taken.
 */
import React, { useMemo } from 'react';
import type { SharedRiver } from '../systems/map/userRiverImport';
import type { LevelData } from '../systems/map/MapSystem.types';
import { summarizeRiver } from '../systems/map/riverSummary';
import type { UserRiver } from '../systems/map/userRiverSession';
import { useT } from '../i18n/useT';

interface RiverPreviewCardProps {
  shared: SharedRiver;
  bootReady: boolean;
  onPlay: (river: UserRiver) => void;
  onOpenInWorkshop?: (level: LevelData) => void;
}

const clock = (sec: number): string => `${Math.floor(Math.round(sec) / 60)}:${String(Math.round(sec) % 60).padStart(2, '0')}`;

export function RiverPreviewCard({ shared, bootReady, onPlay, onOpenInWorkshop }: RiverPreviewCardProps) {
  const t = useT();
  const { river, extras } = shared;
  const { lengthM, segments, biomes } = useMemo(() => summarizeRiver(river.level), [river]);
  return (
    <div className="user-river-shared" role="group" aria-label={t('menu.rivers.sharedAria')}>
      {extras.thumb && (
        <img className="user-river-thumb" src={extras.thumb} alt={t('menu.rivers.thumbAlt', { name: river.label })} width={320} height={180} />
      )}
      <div className="start-menu-map-option-main">
        <span className="start-menu-map-option-title">{t('menu.rivers.shared', { name: river.label })}</span>
        <span className="start-menu-map-option-meta">{t('menu.rivers.length', { count: segments, km: (lengthM / 1000).toFixed(1) })}</span>
        <span className="start-menu-map-option-meta">{biomes.map((b) => t(`biome.${b}` as 'biome.delta')).join(' → ')}</span>
        <span className="start-menu-map-option-meta">
          {extras.verified ? t('menu.rivers.verified', { time: clock(extras.verified.timeSec) }) : t('menu.rivers.unverified')}
        </span>
      </div>
      <div className="start-menu-mode-row">
        <button type="button" className="start-menu-mode-option" disabled={!bootReady} onClick={() => onPlay(river)}>
          {t('menu.rivers.play')}
        </button>
        {onOpenInWorkshop && (
          <button type="button" className="start-menu-mode-option" onClick={() => onOpenInWorkshop(river.level)}>
            {t('menu.rivers.openWorkshop')}
          </button>
        )}
      </div>
    </div>
  );
}
