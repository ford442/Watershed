import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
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

interface GhostBodyProps {
  payload: string | undefined;
  color: string;
  emissive: string;
  /** Draw a hull (a boat with an edge to show) rather than the runner's capsule. */
  hull: boolean;
}

/**
 * Translucent, non-colliding runner silhouette replaying a ghost payload.
 * Kinematic only — no physics body. Shared by the PB and rival replayers
 * (capped at those two bodies — see GhostReplayer below).
 */
function GhostBody({ payload, color, emissive, hull }: GhostBodyProps) {
  const ghostEnabled = useSessionStore((s) => s.ghostEnabled);
  const isPaused = useGameStore((s) => s.isPaused);
  const isWipeout = useGameStore((s) => s.isWipeout);
  const groupRef = useRef<THREE.Group>(null);
  const ghostRef = useRef<DecodedGhost | null>(null);
  const playbackTimeRef = useRef(0);
  const poseRef = useRef<GhostPose>({ px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1, edge: 0 });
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

  useFrame((_, delta) => {
    const ghost = ghostRef.current;
    const group = groupRef.current;
    if (!ghostEnabled || isPaused || isWipeout || !ghost || !group || ghost.sampleCount <= 0) {
      return;
    }

    playbackTimeRef.current += delta;
    const duration = getGhostDurationSec(ghost);
    if (playbackTimeRef.current > duration) {
      playbackTimeRef.current = duration;
    }

    const pose = interpolateGhost(ghost, playbackTimeRef.current, poseRef.current);
    if (!pose) return;

    group.position.set(pose.px, pose.py, pose.pz);
    group.quaternion.set(pose.qx, pose.qy, pose.qz, pose.qw);
    // The edge rides on top of the pose, as on the live hull (KayakVehicle).
    group.rotateZ(-pose.edge);
  });

  if (!ghostEnabled || !hasGhost) {
    return null;
  }

  return (
    <group ref={groupRef}>
      <mesh castShadow={false} receiveShadow={false}>
        {hull ? <boxGeometry args={[0.6, 0.3, 2.7]} /> : <capsuleGeometry args={[0.35, 0.9, 6, 10]} />}
        <meshStandardMaterial
          color={color}
          transparent
          opacity={0.32}
          depthWrite={false}
          emissive={emissive}
          emissiveIntensity={0.35}
          roughness={0.85}
          metalness={0.05}
        />
      </mesh>
    </group>
  );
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
      <GhostBody payload={pbPayload} color="#7ec8ff" emissive="#224466" hull={VEHICLES[vehicle].edgeChannel} />
      {rivalPayload && (
        <GhostBody payload={rivalPayload} color="#f5a623" emissive="#663d0c" hull={VEHICLES[vehicle].edgeChannel} />
      )}
    </>
  );
}
