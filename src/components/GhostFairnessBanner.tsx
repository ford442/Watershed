/**
 * GhostFairnessBanner.tsx — "you are racing 14:00 lumber" (#438 E1).
 *
 * Shown for a few seconds at run start and on every resume, only when there
 * is a ghost to talk about. A PB or rival ghost from a different launch hour
 * or hydro event set is hidden by GhostReplayer; this banner is where the
 * player learns why instead of the ghost silently vanishing.
 */

import { useEffect, useState } from 'react';
import { useGameStore } from '../systems/GameState';
import { useSessionStore } from '../systems/session/sessionStore';
import { getActiveMapId } from '../utils/runContext';
import { currentRunFairness, judgeStoredPB, judgeStoredRival } from '../systems/ghost/raceFairness';
import { formatLaunchHour } from '../i18n/format';
import { useT } from '../i18n/useT';
import { gameEvents } from '../systems/events/GameEvents';

const VISIBLE_MS = 6000;

interface GhostFairnessBannerProps {
  mapLabel: string;
}

export default function GhostFairnessBanner({ mapLabel }: GhostFairnessBannerProps) {
  const t = useT();
  const isPaused = useGameStore((s) => s.isPaused);
  const ghostEnabled = useSessionStore((s) => s.ghostEnabled);
  const [visible, setVisible] = useState(true);
  const [resetTick, setResetTick] = useState(0);

  useEffect(() => {
    return gameEvents.on('watershed-run-reset', () => setResetTick((n) => n + 1));
  }, []);

  useEffect(() => {
    if (isPaused) return;
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [isPaused, resetTick]);

  if (!visible || isPaused || !ghostEnabled) return null;

  const mapId = getActiveMapId();
  const pb = judgeStoredPB(mapId);
  const rival = judgeStoredRival(mapId);
  if (!pb && !rival) return null;

  const hour = currentRunFairness(mapId).launchHour ?? 0;
  const notes: string[] = [];
  if (pb?.kind === 'refused') notes.push(t('hud.ghostHidden', { reason: pb.message }));
  if (rival?.verdict.kind === 'refused') notes.push(t('hud.rivalHidden', { reason: rival.verdict.message }));
  else if (rival?.verdict.kind === 'unverified') notes.push(rival.verdict.message);

  return (
    <div className="ghost-fairness-banner" role="status" data-testid="ghost-fairness-banner">
      <div className="ghost-fairness-banner__title">
        {t('hud.ghostRacing', { hour: formatLaunchHour(hour), map: mapLabel.toUpperCase() })}
      </div>
      {notes.map((note) => (
        <div key={note} className="ghost-fairness-banner__note">
          {note}
        </div>
      ))}
    </div>
  );
}
