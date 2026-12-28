/**
 * PlacementGizmo.tsx — the 3D half of gizmo placement (River Workshop, #611 /
 * #597 D.3): markers for what the selected segment holds, the terrain they
 * snap to, and a `TransformControls` on the one that is selected.
 *
 * The gizmo is three's own `TransformControls` (examples/jsm), not drei's:
 * drei's wrapper imports the three-stdlib barrel, which the game's
 * PointerLockControls already files under vendor-three, so it would have added
 * the whole barrel to the entry path (the trap viewportPrimitives.tsx names).
 *
 * How a drag stays honest:
 *   - the selected marker *is* the gizmo's proxy; handles move it freely, and
 *     every `objectChange` re-snaps it (`dragSnap`: Y from the segment's tile,
 *     yaw to 15°, scale uniform and inside the schema's limits), so what you
 *     see is what will be written;
 *   - nothing touches the store until the pointer comes up: one
 *     `placePlaceable` call, so one undo step per drag, never one per frame;
 *   - orbit is switched off while a handle is held, and `gizmoBusy` keeps the
 *     drag's own pointer-up from re-selecting a segment underneath.
 */

import React, { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { clampScale, dragLift, dragSnap, listPlaceables, readPose, ROTATION_STEP, snapRotation, type Pose } from './placeables';
import { gizmoBusy, setGizmoDragging } from './dragState';
import { segmentFrame, type SegmentFrame } from './segmentFrame';
import { usePreview } from '../preview/previewStore';
import { useWorkshop, workshopStore, type GizmoMode } from '../workshopStore';

/** How close picking frames something, metres (OrbitControls' own minimum is 10). */
const FRAME_DISTANCE = 45;
const FRAME_MIN = 12;

const KIND_COLOR: Record<Pose['ref']['kind'], string> = {
  prop: '#d9b26f',
  hazard: '#ff5a3c',
  checkpoint: '#4ade80',
  spawn: '#38bdf8',
  respawn: '#c084fc',
};

const refKey = (pose: Pose): string => {
  const r = pose.ref;
  switch (r.kind) {
    case 'prop':
      return `prop:${r.segmentIndex}:${r.index}`;
    case 'hazard':
      return `hazard:${r.id}`;
    case 'checkpoint':
      return `checkpoint:${r.index}`;
    case 'spawn':
      return 'spawn';
    case 'respawn':
      return `respawn:${r.segmentIndex}`;
  }
};

/** A pure yaw out of a quaternion (the Euler decomposition flips past ±90°). */
function yawOf(q: THREE.Quaternion): number {
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
}

/** The shape of each kind, at scale 1 around its anchor point. A pin keeps every one findable from a long way off. */
function KindShape({ kind, color }: { kind: Pose['ref']['kind']; color: string }) {
  switch (kind) {
    case 'prop':
      return (
        <mesh position={[0, 0.8, 0]}>
          <dodecahedronGeometry args={[1, 0]} />
          <meshBasicMaterial color={color} />
        </mesh>
      );
    case 'hazard':
      return (
        <>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.15, 0]}>
            <ringGeometry args={[0.94, 1, 64]} />
            <meshBasicMaterial color={color} side={THREE.DoubleSide} transparent opacity={0.8} />
          </mesh>
          <mesh position={[0, 0.9, 0]}>
            <octahedronGeometry args={[0.12, 0]} />
            <meshBasicMaterial color={color} />
          </mesh>
        </>
      );
    case 'checkpoint':
      return (
        <mesh>
          <sphereGeometry args={[1, 24, 16]} />
          <meshBasicMaterial color={color} wireframe transparent opacity={0.35} />
        </mesh>
      );
    case 'spawn':
      return (
        <mesh position={[0, 1.5, 0]}>
          <coneGeometry args={[0.8, 3, 12]} />
          <meshBasicMaterial color={color} />
        </mesh>
      );
    case 'respawn':
      return (
        <mesh position={[0, 1.5, 0]}>
          <octahedronGeometry args={[1.5, 0]} />
          <meshBasicMaterial color={color} />
        </mesh>
      );
  }
}

interface MarkerProps {
  pose: Pose;
  selected: boolean;
  onPick: (e: ThreeEvent<MouseEvent>) => void;
}

/**
 * One placeable. The root group is the gizmo's proxy when selected: it carries
 * position and yaw, plus a *relative* scale that is 1 at rest. The shape inside
 * carries the pose's own scale, so a committed scale needs no bookkeeping.
 */
const Marker = forwardRef<THREE.Group, MarkerProps>(function Marker({ pose, selected, onPick }, ref) {
  const color = selected ? '#ffffff' : KIND_COLOR[pose.ref.kind];
  const base = pose.caps.scale ? pose.scale : 1;
  return (
    <group ref={ref} position={pose.position} rotation={[0, pose.rotationY, 0]} onClick={onPick}>
      <group scale={base}>
        <KindShape kind={pose.ref.kind} color={color} />
      </group>
      {/* The pin: a fixed-size handle to click, whatever the shape's scale. */}
      <mesh position={[0, 2.6, 0]}>
        <sphereGeometry args={[selected ? 0.9 : 0.7, 12, 8]} />
        <meshBasicMaterial color={selected ? '#ffffff' : KIND_COLOR[pose.ref.kind]} depthTest={!selected} />
      </mesh>
    </group>
  );
});

/** The segment's floor, as the tile builds it: what a placement snaps to, drawn as a wire (the live preview draws the floor itself). */
function SegmentTerrain({ frame }: { frame: SegmentFrame }) {
  const geometry = useMemo(() => {
    const tile = frame.tile;
    if (!tile) return null;
    const cols = tile.segmentsX + 1;
    const positions = new Float32Array(tile.vertexCount * 3);
    for (let iz = 0; iz <= tile.segmentsZ; iz += 1) {
      const p = frame.path.getPoint(iz / tile.segmentsZ);
      for (let ix = 0; ix < cols; ix += 1) {
        const i = iz * cols + ix;
        positions[i * 3] = p.x + tile.x[i]!;
        positions[i * 3 + 1] = p.y + tile.h[i]!;
        positions[i * 3 + 2] = p.z;
      }
    }
    const index: number[] = [];
    for (let iz = 0; iz < tile.segmentsZ; iz += 1) {
      for (let ix = 0; ix < tile.segmentsX; ix += 1) {
        const a = iz * cols + ix;
        index.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(index);
    return g;
  }, [frame]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  if (!geometry) return null;
  return (
    <mesh geometry={geometry} renderOrder={-1}>
      <meshBasicMaterial color="#3d6b52" wireframe transparent opacity={0.28} />
    </mesh>
  );
}

interface DragStart {
  pose: Pose;
  lift: number;
  mode: GizmoMode;
  /** The proxy's transform when the handle was grabbed: a release that left it here writes nothing. */
  from: { position: THREE.Vector3; yaw: number; scale: number };
}

/** Configure the handle set for a mode: terrain-bound translation, yaw only, uniform scale. */
function configure(controls: TransformControls, mode: GizmoMode, pose: Pose | null): void {
  controls.mode = mode;
  controls.space = 'world';
  controls.showY = mode !== 'translate';
  controls.showXY = mode !== 'translate' && mode !== 'rotate';
  controls.showYZ = mode !== 'translate' && mode !== 'rotate';
  controls.showX = mode !== 'rotate';
  controls.showZ = mode !== 'rotate';
  controls.size = 1.6;
  controls.showE = false;
  controls.showXYZE = false;
  controls.rotationSnap = ROTATION_STEP;
  controls.enabled = pose !== null && pose.caps[mode === 'translate' ? 'move' : mode];
}

export default function PlacementGizmo() {
  const level = useWorkshop((s) => s.level);
  const segmentIndex = useWorkshop((s) => s.selectedSegmentIndex);
  const selected = useWorkshop((s) => s.selectedPlaceable);
  const mode = useWorkshop((s) => s.gizmoMode);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const orbit = useThree((s) => s.controls) as unknown as {
    enabled: boolean;
    target: THREE.Vector3;
    update(): void;
  } | null;
  const [proxy, setProxy] = useState<THREE.Group | null>(null);

  const poses = useMemo(
    () =>
      level
        ? listPlaceables(level, segmentIndex)
            .map((ref) => readPose(level, ref))
            .filter((p): p is Pose => p !== null)
        : [],
    [level, segmentIndex],
  );
  const selectedKey = selected ? poses.find((p) => JSON.stringify(p.ref) === JSON.stringify(selected)) : undefined;
  const frame = level ? segmentFrame(level, segmentIndex) : null;

  // What the drag handlers read: the latest values without re-creating the controls.
  const live = useRef({ level, selected: selectedKey ?? null, mode });
  live.current = { level, selected: selectedKey ?? null, mode };
  const start = useRef<DragStart | null>(null);

  const controls = useMemo(() => new TransformControls(camera, gl.domElement), [camera, gl.domElement]);

  useEffect(() => {
    const helper = controls.getHelper();
    scene.add(helper);
    return () => {
      scene.remove(helper);
      controls.dispose();
    };
  }, [controls, scene]);

  // Attach to the selected marker, with the handle set for the mode.
  useEffect(() => {
    configure(controls, mode, selectedKey ?? null);
    if (proxy && selectedKey) controls.attach(proxy);
    else controls.detach();
    return () => {
      controls.detach();
    };
  }, [controls, proxy, mode, selectedKey]);

  useEffect(() => {
    const resync = () => {
      // Put the proxy back on what the level says (after a commit, or a drag that went nowhere).
      const now = workshopStore.getState();
      const sel = now.selectedPlaceable;
      const pose = now.level && sel ? readPose(now.level, sel) : null;
      if (!proxy || !pose) return;
      proxy.position.set(...pose.position);
      proxy.rotation.set(0, pose.rotationY, 0);
      proxy.scale.set(1, 1, 1);
    };

    const onDragging = (e: { value: unknown }) => {
      const dragging = e.value === true;
      if (orbit) orbit.enabled = !dragging;
      setGizmoDragging(dragging);
      const { level: lv, selected: sel, mode: m } = live.current;
      if (dragging) {
        start.current =
          lv && sel && proxy
            ? {
                pose: sel,
                lift: dragLift(lv, sel),
                mode: m,
                from: { position: proxy.position.clone(), yaw: yawOf(proxy.quaternion), scale: proxy.scale.x },
              }
            : null;
        return;
      }
      const begun = start.current;
      start.current = null;
      if (!begun || !proxy) return;
      const { from } = begun;
      const unmoved =
        proxy.position.distanceToSquared(from.position) < 1e-10 &&
        Math.abs(yawOf(proxy.quaternion) - from.yaw) < 1e-6 &&
        Math.abs(proxy.scale.x - from.scale) < 1e-6;
      if (unmoved) {
        resync();
        return;
      }
      // One commit, on release: the proxy is already snapped, the store snaps again and writes it.
      const input =
        begun.mode === 'translate'
          ? { position: [proxy.position.x, proxy.position.y, proxy.position.z] as [number, number, number] }
          : begun.mode === 'rotate'
            ? { rotationY: yawOf(proxy.quaternion) }
            : { scale: clampScale(begun.pose.ref.kind, begun.pose.scale * proxy.scale.x) };
      workshopStore.getState().placePlaceable(begun.pose.ref, input);
      resync();
    };

    const onObject = () => {
      const begun = start.current;
      const lv = live.current.level;
      if (!begun || !proxy || !lv) return;
      if (begun.mode === 'translate') {
        const snapped = dragSnap(lv, begun.pose, [proxy.position.x, proxy.position.y, proxy.position.z], begun.lift);
        proxy.position.set(...snapped);
      } else if (begun.mode === 'rotate') {
        proxy.rotation.set(0, snapRotation(yawOf(proxy.quaternion)), 0);
      } else {
        // Uniform: whichever axis moved most speaks for all three, then the schema's limits.
        const d = [proxy.scale.x, proxy.scale.y, proxy.scale.z].reduce((a, v) => (Math.abs(v - 1) > Math.abs(a - 1) ? v : a), 1);
        const clamped = clampScale(begun.pose.ref.kind, begun.pose.scale * d) / begun.pose.scale;
        proxy.scale.set(clamped, clamped, clamped);
      }
    };

    controls.addEventListener('dragging-changed', onDragging);
    controls.addEventListener('objectChange', onObject);
    return () => {
      controls.removeEventListener('dragging-changed', onDragging);
      controls.removeEventListener('objectChange', onObject);
      setGizmoDragging(false);
      if (orbit) orbit.enabled = true;
    };
  }, [controls, proxy, orbit]);

  // Picking something frames it (never zooms out): orbit around it, no farther than FRAME_DISTANCE.
  const framed = useRef<string | null>(null);
  useEffect(() => {
    const key = selectedKey ? refKey(selectedKey) : null;
    if (key === framed.current) return;
    framed.current = key;
    if (!selectedKey || !orbit) return;
    const target = new THREE.Vector3(...selectedKey.position);
    const offset = camera.position.clone().sub(orbit.target);
    const distance = Math.max(FRAME_MIN, Math.min(FRAME_DISTANCE, offset.length()));
    offset.setLength(distance);
    orbit.target.copy(target);
    camera.position.copy(target).add(offset);
    orbit.update();
  }, [selectedKey, orbit, camera]);

  // A commit that changed the level moves the pose under the proxy: follow it.
  useEffect(() => {
    if (!proxy || !selectedKey) return;
    proxy.position.set(...selectedKey.position);
    proxy.rotation.set(0, selectedKey.rotationY, 0);
    proxy.scale.set(1, 1, 1);
  }, [proxy, selectedKey]);

  // The live preview draws the same floor, solid and with its water: the wire would only cover it.
  const previewed = usePreview((s) => s.enabled && (s.readout?.revision ?? 0) > 0);

  return (
    <group name="placement">
      {frame && !previewed && <SegmentTerrain frame={frame} />}
      {poses.map((pose) => {
        const isSelected = selectedKey === pose;
        return (
          <Marker
            key={refKey(pose)}
            ref={isSelected ? setProxy : undefined}
            pose={pose}
            selected={isSelected}
            onPick={(e) => {
              // A click that ended an orbit or a gizmo drag is not a pick.
              if (e.delta > 4 || gizmoBusy()) return;
              e.stopPropagation();
              workshopStore.getState().selectPlaceable(pose.ref);
            }}
          />
        );
      })}
    </group>
  );
}
