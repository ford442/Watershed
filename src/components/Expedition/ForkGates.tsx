/**
 * ForkGates.tsx — the fork in the river (#684 B): a line across the outlet of the pool, and on it
 * two gates, each hung with the sign of the channel behind it (`channelLook.ts`: a shape and a
 * colour, the same as on its card). Which one the vehicle passes under is the choice; the side it
 * is on now is the brighter one.
 *
 * Drawn from the scene's side only: the line the sim reads is the same path fraction of the same
 * segment frame. One set of meshes for the whole run, moved from fork to fork and repainted, so the
 * second fork compiles nothing.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { WATER_LEVEL } from '../../constants/game';
import type { ForkAhead } from '../../systems/expedition/expeditionRun';
import type { ChannelCharacter } from '../../systems/expedition/expeditionTables';
import { getSegmentFrame, getSegmentFrames, resolveSegmentAnchor, subscribeSegmentFrames } from '../../systems/map/segmentFrames';
import { CHANNEL_LOOK } from '../../ui/expedition/channelLook';
import { getForkReadout } from '../../ui/expedition/forkReadout';

/** Half the line, m (the pool's water is 34–38 m across), and the height it hangs at. */
const HALF = 20;
const HEIGHT = 12;
const SIGN = 7;
const SIGN_PX = 256;
/** How far down the curtain of a gate reaches, and its opacity on the other side and on the vehicle's. */
const CURTAIN = HEIGHT - 1;
const FAINT = 0.1;
const LIT = 0.3;
const WOOD = '#6b4a30';
const SIDES = [0, 1] as const;

/** A sign: the channel's mark on a dark disc, ringed in its colour. */
function paintSign(canvas: HTMLCanvasElement, character: ChannelCharacter): void {
  const { path, colour } = CHANNEL_LOOK[character];
  const g = canvas.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, SIGN_PX, SIGN_PX);
  g.fillStyle = 'rgba(11, 15, 20, 0.88)';
  g.strokeStyle = colour;
  g.lineWidth = 12;
  g.beginPath();
  g.arc(SIGN_PX / 2, SIGN_PX / 2, SIGN_PX / 2 - 10, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  const scale = (SIGN_PX * 0.56) / 24;
  g.save();
  g.translate(SIGN_PX * 0.22, SIGN_PX * 0.22);
  g.scale(scale, scale);
  g.lineWidth = 2.6;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.stroke(new Path2D(path));
  g.restore();
}

/** White, from solid at the line to nothing at the water: the curtain's alpha. */
function curtainTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 64;
  const g = canvas.getContext('2d');
  if (g) {
    const fade = g.createLinearGradient(0, 0, 0, 64);
    fade.addColorStop(0, 'rgba(255,255,255,1)');
    fade.addColorStop(1, 'rgba(255,255,255,0.15)');
    g.fillStyle = fade;
    g.fillRect(0, 0, 4, 64);
  }
  return new THREE.CanvasTexture(canvas);
}

function makeSide() {
  const canvas = document.createElement('canvas');
  canvas.width = SIGN_PX;
  canvas.height = SIGN_PX;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { canvas, texture };
}

export function ForkGates({ fork }: { fork: ForkAhead }) {
  const frames = useSyncExternalStore(subscribeSegmentFrames, getSegmentFrames, getSegmentFrames);
  const fade = useMemo(curtainTexture, []);
  const sides = useMemo(() => SIDES.map(makeSide), []);
  const curtains = useRef<Array<THREE.MeshBasicMaterial | null>>([null, null]);

  useEffect(
    () => () => {
      fade.dispose();
      for (const { texture } of sides) texture.dispose();
    },
    [fade, sides],
  );
  useEffect(() => {
    fork.channels?.forEach((card, i) => {
      const { canvas, texture } = sides[i]!;
      paintSign(canvas, card.character);
      texture.needsUpdate = true;
      curtains.current[i]?.color.set(CHANNEL_LOOK[card.character].colour);
    });
  }, [fork.channels, sides]);

  useFrame(() => {
    const { side } = getForkReadout();
    for (const i of SIDES) {
      const material = curtains.current[i];
      if (material) material.opacity = i === side ? LIT : FAINT;
    }
  });

  const pool = useMemo(() => {
    const frame = frames.length > 0 ? getSegmentFrame(fork.segment) : null;
    return frame ? resolveSegmentAnchor(frame, { t: fork.t, lateral: 0 }) : null;
  }, [frames, fork.segment, fork.t]);

  // Until its pool is on the river the line waits out of sight, compiled.
  return (
    <group name="fork-gates" position={pool ? [pool[0], pool[1] + WATER_LEVEL, pool[2]] : [0, -1e4, 0]} visible={pool !== null && fork.channels !== null}>
      {[-HALF, HALF].map((x) => (
        <mesh key={x} position={[x, HEIGHT / 2 - 2, 0]}>
          <cylinderGeometry args={[0.35, 0.5, HEIGHT + 5, 8]} />
          <meshStandardMaterial color={WOOD} roughness={0.95} />
        </mesh>
      ))}
      <mesh position={[0, HEIGHT, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.22, 0.22, HALF * 2, 6]} />
        <meshStandardMaterial color={WOOD} roughness={0.95} />
      </mesh>
      {SIDES.map((i) => {
        const x = (i === 0 ? -1 : 1) * (HALF / 2 + 0.5);
        return (
          <group key={i} position={[x, 0, 0]}>
            <mesh position={[0, HEIGHT - SIGN / 2 - 0.3, 0.1]} renderOrder={3}>
              <planeGeometry args={[SIGN, SIGN]} />
              <meshBasicMaterial map={sides[i]!.texture} transparent depthWrite={false} fog={false} side={THREE.DoubleSide} />
            </mesh>
            <mesh position={[0, HEIGHT - CURTAIN / 2, 0]} renderOrder={2}>
              <planeGeometry args={[HALF - 1, CURTAIN]} />
              <meshBasicMaterial
                ref={(material: THREE.MeshBasicMaterial | null) => {
                  curtains.current[i] = material;
                }}
                map={fade}
                transparent
                opacity={FAINT}
                depthWrite={false}
                side={THREE.DoubleSide}
              />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}
