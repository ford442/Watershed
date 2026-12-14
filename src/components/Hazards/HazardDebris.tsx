/**
 * HazardDebris.tsx — a log jam's logs and an ice bridge's chunks, in the world (#610).
 *
 * Part of the hazard telegraph's lazy chunk (HazardTelegraph mounts it). The sim
 * poses every piece each step (hazardDebris.ts) into hazardLive's buffer; this
 * only draws that buffer, one InstancedMesh per hazard, and steps nothing:
 *
 *  - a jam hangs across the channel from the moment it is armed; as its telegraph
 *    runs out the logs shudder harder (`1 - secondsLeft / phaseSeconds`), then
 *    go downstream the way the sim has them;
 *  - the span's chunks hang and shake the same way, then fall. Each one that is
 *    falling or about to land puts a pale disc on the water under it — where it
 *    will land, a second or so ahead — so a player can read the gap in it.
 *
 * Colour is a material, not a signal: the warning itself is the HUD banner's
 * glyph and word, the captions and the sound. Plain `MeshBasicMaterial`, so the
 * pieces are drawn the same on the TSL and the GLSL backends and compile no lit
 * program mid-run. The shake reads the render clock — a look, not sim state.
 */
import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { getLiveHazards, getLiveHazardsVersion, type LiveHazard } from '../../systems/hazards/hazardLive';
import { DEBRIS_MOVING, DEBRIS_STRIDE, DEBRIS_WAITING } from '../../systems/hazards/hazardDebris';

/** Shake of a waiting piece at the end of its telegraph, metres. */
const SHAKE = 0.35;
const SHAKE_HZ = 23;
/** Opacity of a landing disc, and how far it sits over the water. */
const DISC_OPACITY = 0.38;
const DISC_LIFT = 0.05;

interface Drawn {
  id: string;
  kind: LiveHazard['kind'];
  hazard: LiveHazard;
  pieces: THREE.InstancedMesh;
  discs: THREE.InstancedMesh | null;
}

function geometryFor(kind: LiveHazard['kind']): THREE.BufferGeometry {
  // A log lies along the stream (z), an ice slab is a flat block; both unit-sized, scaled by the piece's radius.
  return kind === 'logJam' ? new THREE.CylinderGeometry(0.4, 0.4, 3.4, 10).rotateX(Math.PI / 2) : new THREE.BoxGeometry(1.6, 0.7, 1.6);
}

const LOG_COLOURS = ['#6a4a2e', '#7a5636', '#58402a'];
const ICE_COLOURS = ['#bfe4f2', '#d8f1fa', '#a6d3e6'];

function build(hazard: LiveHazard): Drawn | null {
  const debris = hazard.debris;
  if (!debris) return null;
  const pieces = new THREE.InstancedMesh(
    geometryFor(hazard.kind),
    new THREE.MeshBasicMaterial({ toneMapped: false }),
    debris.count,
  );
  const palette = (hazard.kind === 'logJam' ? LOG_COLOURS : ICE_COLOURS).map((c) => new THREE.Color(c));
  for (let i = 0; i < debris.count; i += 1) pieces.setColorAt(i, palette[i % palette.length]!);
  pieces.frustumCulled = false;
  pieces.renderOrder = 4;
  let discs: THREE.InstancedMesh | null = null;
  if (hazard.kind === 'iceBridge') {
    discs = new THREE.InstancedMesh(
      new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#e8f8ff', transparent: true, opacity: DISC_OPACITY, depthWrite: false, toneMapped: false }),
      debris.count,
    );
    discs.frustumCulled = false;
    discs.renderOrder = 3;
  }
  return { id: hazard.id, kind: hazard.kind, hazard, pieces, discs };
}

function dispose(d: Drawn): void {
  d.pieces.geometry.dispose();
  (d.pieces.material as THREE.Material).dispose();
  d.pieces.dispose();
  if (d.discs) {
    d.discs.geometry.dispose();
    (d.discs.material as THREE.Material).dispose();
    d.discs.dispose();
  }
}

const dummy = new THREE.Object3D();
const zero = new THREE.Matrix4().makeScale(0, 0, 0);

/** Write this frame's pose of one hazard's pieces into its instanced meshes. */
function pose(d: Drawn, time: number): void {
  const debris = d.hazard.debris!;
  const data = debris.data;
  const phase = d.hazard.phase;
  const left = d.hazard.secondsLeft ?? 0;
  const length = d.hazard.phaseSeconds ?? 0;
  // How close the break is: 0 armed, rising through the telegraph, 1 once it is active.
  const strain = phase === 'armed' ? 0 : phase === 'telegraph' ? (length > 0 ? 1 - left / length : 1) : 1;
  for (let i = 0; i < debris.count; i += 1) {
    const o = i * DEBRIS_STRIDE;
    const state = data[o + 4]!;
    const radius = data[o + 3]!;
    const x = data[o]!;
    const y = data[o + 1]!;
    const z = data[o + 2]!;
    const shake = state === DEBRIS_WAITING ? SHAKE * strain * Math.sin(time * SHAKE_HZ + i * 1.7) : 0;
    dummy.position.set(x + shake, y + (state === DEBRIS_WAITING ? shake * 0.4 : 0), z);
    dummy.rotation.set(0, d.kind === 'logJam' ? Math.sin(time * 0.7 + i) * 0.15 : i * 0.9, d.kind === 'iceBridge' && state === DEBRIS_MOVING ? time * 2 + i : 0);
    dummy.scale.setScalar(radius / 1.4);
    dummy.updateMatrix();
    d.pieces.setMatrixAt(i, dummy.matrix);
    if (d.discs) {
      // Only a chunk that has let go and not yet landed marks the water under it.
      const falling = state === DEBRIS_MOVING;
      if (falling) {
        // On the water under the chunk: its height less its lift.
        dummy.position.set(x, y - data[o + 5]! + DISC_LIFT, z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(radius * 1.1);
        dummy.updateMatrix();
        d.discs.setMatrixAt(i, dummy.matrix);
      } else {
        d.discs.setMatrixAt(i, zero);
      }
    }
  }
  d.pieces.instanceMatrix.needsUpdate = true;
  if (d.discs) d.discs.instanceMatrix.needsUpdate = true;
}

export default function HazardDebris(): React.ReactElement {
  const group = useMemo(() => new THREE.Group(), []);
  const state = useMemo(() => ({ version: -1, drawn: [] as Drawn[] }), []);

  useEffect(
    () => () => {
      for (const d of state.drawn) dispose(d);
      state.drawn = [];
      group.clear();
    },
    [group, state],
  );

  useFrame(({ clock }) => {
    const version = getLiveHazardsVersion();
    if (version !== state.version) {
      state.version = version;
      for (const d of state.drawn) dispose(d);
      group.clear();
      state.drawn = [];
      for (const hazard of getLiveHazards()) {
        const d = build(hazard);
        if (!d) continue;
        state.drawn.push(d);
        group.add(d.pieces);
        if (d.discs) group.add(d.discs);
      }
    }
    for (const d of state.drawn) pose(d, clock.elapsedTime);
  });

  return <primitive object={group} />;
}
