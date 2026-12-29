import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useGameStore } from '../systems/GameState';
import { useSessionStore } from '../systems/session/sessionStore';
import { getRunGhostData } from '../systems/persistence/PersistenceSystem';
import { getActiveMapId, getActiveRunKey } from '../utils/runContext';
import { ensureBundledRival, bundledRivalVersion, subscribeBundledRival } from '../systems/ghost/bundledRival';
import { judgeStoredPB, judgeStoredRival } from '../systems/ghost/raceFairness';
import {
  getGhostDurationSec,
  interpolateGhost,
  loadGhostFromBase64,
  type GhostPose,
} from '../systems/ghost/ghostPlayback';
import type { DecodedGhost } from '../systems/ghost/ghostCodec';
import { gameEvents } from '../systems/events/GameEvents';
import { VEHICLES } from '../vehicles/registry';
import { GhostBody } from './GhostBody';

interface RecordedGhostProps {
  payload: string | undefined;
  color: string;
  emissive: string;
  hull: boolean;
}

/**
 * A ghost payload on the ghost renderer (GhostBody), played on the run's own time. Shared by the
 * PB and rival replayers (capped at those two bodies — see GhostReplayer below).
 */
function RecordedGhost({ payload, color, emissive, hull }: RecordedGhostProps) {
  const ghostEnabled = useSessionStore((s) => s.ghostEnabled);
  const isPaused = useGameStore((s) => s.isPaused);
  const isWipeout = useGameStore((s) => s.isWipeout);
  const ghostRef = useRef<DecodedGhost | null>(null);
  const playbackTimeRef = useRef(0);
  const [hasGhost, setHasGhost] = useState(false);

  useEffect(() => {
    const decoded = loadGhostFromBase64(payload);
    ghostRef.current = decoded;
    playbackTimeRef.current = 0;
    setHasGhost(!!decoded && decoded.sampleCount > 0);
  }, [payload]);

  useEffect(() => {
    return gameEvents.on('watershed-run-reset', () => {
      playbackTimeRef.current = 0;
    });
  }, []);

  const sample = (delta: number, out: GhostPose): GhostPose | null => {
    const ghost = ghostRef.current;
    if (isPaused || isWipeout || !ghost) return null;
    playbackTimeRef.current = Math.min(playbackTimeRef.current + delta, getGhostDurationSec(ghost));
    return interpolateGhost(ghost, playbackTimeRef.current, out);
  };

  if (!ghostEnabled || !hasGhost) return null;
  return <GhostBody sample={sample} color={color} emissive={emissive} hull={hull} />;
}

interface GhostReplayerProps {
  runKey?: string;
}

/**
 * PB ghost (cyan) plus, when one is loaded, a rival ghost (amber) — capped at
 * these two bodies to protect the instancing budget (#375 Phase C).
 *
 * Either body is withheld when it was recorded at a different launch hour or
 * hydro event set (#438 E1) — GhostFairnessBanner says why.
 */
export default function GhostReplayer({ runKey }: GhostReplayerProps) {
  // Re-read on every pause/resume — a rival loaded via PauseMenu takes effect
  // the moment the player resumes, without needing a remount.
  const isPaused = useGameStore((s) => s.isPaused);
  const mapId = getActiveMapId();
  const vehicle = useGameStore((s) => s.vehicleType);
  // The bundled racer ghost loads once per map × vehicle, then re-judges here.
  useSyncExternalStore(subscribeBundledRival, bundledRivalVersion);
  useEffect(() => {
    void ensureBundledRival(mapId, vehicle);
  }, [mapId, vehicle]);
  const effectiveRunKey = runKey ?? getActiveRunKey(mapId);
  const pbRefused = judgeStoredPB(mapId)?.kind === 'refused';
  const pbPayload = pbRefused ? undefined : getRunGhostData(effectiveRunKey);
  const rival = judgeStoredRival(mapId);
  const rivalPayload = rival && rival.verdict.kind !== 'refused' ? rival.file.ghostData : undefined;
  void isPaused;

  return (
    <>
      <RecordedGhost payload={pbPayload} color="#7ec8ff" emissive="#224466" hull={VEHICLES[vehicle].edgeChannel} />
      {rivalPayload && (
        <RecordedGhost payload={rivalPayload} color="#f5a623" emissive="#663d0c" hull={VEHICLES[vehicle].edgeChannel} />
      )}
    </>
  );
}
