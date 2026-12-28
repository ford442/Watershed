/**
 * PreviewStage.tsx — the live preview in the Workshop's viewport (#658 B): the selected reach's
 * canyon floor, its water, and the flood line. A lazy chunk of its own (Workshop.tsx mounts it
 * while the preview is on), so the start-from screen pays for none of it.
 *
 * It owns the session's lifetime: the sim worker starts when this mounts and is terminated when
 * it unmounts. Edits are debounced here; the session decides what they touch. While the tab is
 * hidden nothing steps, and the time away is dropped rather than caught up.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { geometryFromBuffers } from '../../components/TrackSegment/hooks/geometryBuilders';
import { getLoadedNodeMaterials } from '../../materials/nodeMaterials';
import type { WaterFieldRenderer } from '../../rendering/compute/waterField';
import { advanceWaterFieldWindow, meanSweFlow, waterFieldBudget } from '../../rendering/compute/waterFieldCore';
import type { SweWindow } from '../../systems/water/sweScroll';
import { traceEnd, traceName, traceStart } from '../../debug/trace/traceProbe';
import { useWorkshop } from '../workshopStore';
import { previewStore, usePreview } from './previewStore';
import { openPreviewSession, type PreviewSession } from './previewSession';
import { NO_RAYCAST } from '../viewportPrimitives';
import { createFloodGeometry, createPreviewFloorMaterial, createPreviewWaterMaterial, createSheetGeometry, writeFlood, writeSheet } from './previewWater';

/** Quiet after an edit before the river is rebuilt (ms). */
const EDIT_DEBOUNCE_MS = 250;
/** How often the bar's numbers change (s): legible, and not a React render per frame. */
const READOUT_SECONDS = 0.25;
/** A frame longer than this was a stall or a hidden tab, not time that passed in the river. */
const MAX_FRAME_SECONDS = 0.1;
/** 256² on the fragment ping-pong: the Workshop's Canvas is always the WebGL2 backend. */
const FIELD = waterFieldBudget('medium', false);
const NO_IMPULSES = new Float32Array(0);

const FRAME_SPAN = traceName('preview frame', 'workshop');

export default function PreviewStage() {
  const [session, setSession] = useState<PreviewSession | null>(null);

  useEffect(() => {
    let live = true;
    let opened: PreviewSession | null = null;
    previewStore.setState({ status: 'starting', readout: null });
    openPreviewSession().then(
      (next) => {
        if (!live) {
          next.dispose();
          return;
        }
        opened = next;
        setSession(next);
        previewStore.setState({ status: 'live' });
      },
      (error: unknown) => {
        console.warn('[workshop preview] no live water', error);
        if (live) previewStore.setState({ status: 'failed' });
      },
    );
    return () => {
      live = false;
      opened?.dispose();
      previewStore.setState({ status: 'off', readout: null });
    };
  }, []);

  return session ? <PreviewReach session={session} /> : null;
}

function PreviewReach({ session }: { session: PreviewSession }) {
  const gl = useThree((s) => s.gl);
  const level = useWorkshop((s) => s.level);
  const focus = useWorkshop((s) => s.selectedSegmentIndex);
  const pendingTrigger = usePreview((s) => s.pendingTrigger);
  const [tilesRevision, setTilesRevision] = useState(0);

  const first = useRef(true);
  useEffect(() => {
    if (!level) return undefined;
    if (first.current) {
      first.current = false;
      session.setLevel(level);
      return undefined;
    }
    const id = setTimeout(() => session.setLevel(level), EDIT_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [session, level]);
  useEffect(() => session.setFocus(focus), [session, focus]);
  useEffect(() => {
    if (pendingTrigger === null) return;
    previewStore.setState({ pendingTrigger: null });
    session.trigger(pendingTrigger);
  }, [session, pendingTrigger]);

  // --- The water ------------------------------------------------------------
  const water = useMemo(() => {
    const sheet = createSheetGeometry();
    const flood = createFloodGeometry();
    const surface = createPreviewWaterMaterial();
    const line = new THREE.MeshBasicMaterial({ color: '#ffb020', side: THREE.DoubleSide });
    const field = getLoadedNodeMaterials()?.waterField.createWaterField(FIELD.size, FIELD.driver) ?? null;
    return { sheet, flood, surface, line, field };
  }, []);
  useEffect(
    () => () => {
      water.sheet.dispose();
      water.flood.dispose();
      water.surface.material.dispose();
      water.line.dispose();
      water.field?.dispose();
    },
    [water],
  );

  const field = useRef<{ window: SweWindow | null; version: number; step: number }>({ window: null, version: -1, step: 0 });
  const sinceReadout = useRef(0);

  useFrame((_, delta) => {
    if (document.hidden) return;
    const started = traceStart();
    const { speed } = previewStore.getState();
    const fresh = session.frame(Math.min(delta, MAX_FRAME_SECONDS), speed);
    if (session.tilesRevision !== tilesRevision) setTilesRevision(session.tilesRevision);
    if (fresh) {
      writeSheet(water.sheet, session);
      writeFlood(water.flood, session);
      stepField();
    }
    sinceReadout.current += delta;
    if (sinceReadout.current >= READOUT_SECONDS || (fresh && previewStore.getState().readout?.revision !== session.riverRevision)) {
      sinceReadout.current = 0;
      publish();
    }
    traceEnd(FRAME_SPAN, started);
  });

  /** One visual-field step per SWE frame, on a window over the reach being edited. */
  const stepField = () => {
    if (!water.field) return;
    const swe = session.snapshot();
    const state = field.current;
    if (!swe.flowTexture || swe.version === state.version) return;
    state.version = swe.version;
    const at = session.focusPoint;
    const advance = advanceWaterFieldWindow(state.window, at.x, at.z, 0, 0, FIELD);
    if (!advance) return;
    const flow = meanSweFlow(swe.flowTexture.image.data as Uint16Array, swe.width * swe.height);
    water.field.step(
      gl as unknown as WaterFieldRenderer,
      {
        size: FIELD.size,
        cellSize: FIELD.cellSize,
        originCellX: advance.window.cellX,
        originCellZ: advance.window.cellZ,
        shiftX: advance.shiftX,
        shiftZ: advance.shiftZ,
        dt: swe.stepInterval,
        step: state.step,
        swe: { width: swe.width, height: swe.height, originX: swe.originX, originZ: swe.originZ, cellSize: swe.cellSize },
        flowX: flow.x,
        flowZ: flow.z,
        impulses: NO_IMPULSES,
        impulseCount: 0,
      },
      swe.flowTexture,
    );
    state.window = advance.window;
    state.step = (state.step + 1) >>> 0;
    water.surface.setField(water.field.texture, advance.window.originX, advance.window.originZ, FIELD.size * FIELD.cellSize);
  };

  const publish = () => {
    if (session.failed) {
      previewStore.setState({ status: 'failed', readout: null });
      return;
    }
    if (session.riverRevision === 0) return;
    const { now, peak } = session.widths();
    const hazard = session.liveHazard();
    previewStore.setState({
      readout: {
        clock: session.clock,
        widthNow: now,
        widthPeak: peak,
        revision: session.riverRevision,
        hazard: hazard ? { id: hazard.id, kind: hazard.kind, phase: hazard.phase, secondsLeft: hazard.secondsLeft } : null,
      },
    });
  };

  return (
    <group name="workshop-preview">
      <Floors session={session} revision={tilesRevision} />
      <mesh geometry={water.sheet} material={water.surface.material} frustumCulled={false} renderOrder={2} raycast={NO_RAYCAST} />
      <mesh geometry={water.flood} material={water.line} frustumCulled={false} renderOrder={3} raycast={NO_RAYCAST} />
    </group>
  );
}

/** The canyon floors on screen. One geometry per build key, so an edit replaces only what it changed. */
function Floors({ session, revision }: { session: PreviewSession; revision: number }) {
  const material = useMemo(createPreviewFloorMaterial, []);
  useEffect(() => () => material.dispose(), [material]);
  const live = useRef(new Map<string, THREE.BufferGeometry>());
  const floors = useMemo(() => {
    void revision;
    return session.meshes().flatMap(({ key, meshes }) => {
      const geometry = live.current.get(key) ?? geometryFromBuffers(meshes.canyon);
      return geometry ? [{ key, geometry }] : [];
    });
  }, [session, revision]);
  useEffect(() => {
    const held = live.current;
    const keep = new Set(floors.map((f) => f.key));
    for (const [key, geometry] of held) {
      if (keep.has(key)) continue;
      geometry.dispose();
      held.delete(key);
    }
    for (const { key, geometry } of floors) held.set(key, geometry);
  }, [floors]);
  useEffect(() => {
    const held = live.current;
    return () => {
      for (const geometry of held.values()) geometry.dispose();
      held.clear();
    };
  }, []);
  return floors.map(({ key, geometry }) => (
    <mesh key={key} geometry={geometry} material={material} raycast={NO_RAYCAST} />
  ));
}
