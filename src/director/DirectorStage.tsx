/**
 * DirectorStage — Director mode inside the Canvas (lazy; `?director=` pages only).
 *
 * A Director page is a harness page: the screenshot API (harness/screenshotApi.ts)
 * starts this once, with the vehicle ref and its frame-0 check, so the entry
 * carries nothing of Director mode. It finds the game's R3F root (the
 * scripted one, `frameloop="never"`) and subscribes to its frame loop as a
 * useFrame would:
 *
 * - at −1 (after SimCore's −90 step) it steps the camera rig on the frame's
 *   ghost time, places a stand-in body for the first-person runner (who has
 *   none) and samples what the soundtrack mixes from during an export;
 * - at 0.5, after every gameplay subscriber, it lends the gameplay camera the
 *   shot's view for the render, and at 2, after the post pipeline has drawn
 *   (1), restores it bit for bit (cameraSwap.ts). The runner's camera is sim
 *   state; the run never sees the Director's.
 *
 * It also opens the panel (DirectorPanel) in a DOM root of its own.
 *
 * Every frame here is a scripted frame (`frameloop="never"`; only
 * `stepScripted` advances the root), so the frame counter is the ghost clock.
 */
import { lazy, Suspense, type RefObject } from 'react';
import { createRoot } from 'react-dom/client';
import { _roots, type RenderCallback, type RootStore } from '@react-three/fiber';
import * as THREE from 'three';
import { getReplayGhostUrl } from '../input/scriptedRun';
import { loadReplayPlan } from '../input/replay';
import { decodeGhostFromBase64 } from '../systems/ghost/ghostCodec';
import { gameEvents } from '../systems/events/GameEvents';
import { useGameStore } from '../systems/GameState';
import { useSessionStore } from '../systems/session/sessionStore';
import { getActiveSurvivalModifiers } from '../systems/journey/runSession';
import { isGlacialBiome } from '../configs/TrackBiomes';
import { sampleSweStage } from '../systems/water/sweStageProbe';
import type { VehicleRigidBodyRef } from '../experience/types';
import { createRigContext, createRigState, stepRig, type RigContext, type RigInput } from './cameraRigs';
import { ghostPathFromGhost, type GhostPath } from './ghostPath';
import { registerDirectorStage } from './directorSession';
import { bindDirectorGhost, useDirectorStore } from './directorStore';
import { DIRECTOR_FPS, vec3, type CameraPose } from './directorTypes';
import type { AudioFrameRecorder } from './offlineAudio';
import { createFreeCamera } from './freeCamera';
import { createCameraSnapshot, lendView, restoreCamera } from './cameraSwap';

const DirectorPanel = lazy(() => import('./DirectorPanel'));

/** After the sim step (−90) and the sky (−85): the rig follows this frame's body. */
export const DIRECTOR_PRIORITY = -1;
/**
 * The view is lent after every gameplay subscriber (≤ 0) and before the planar
 * mirror (WaterReflection, 0.75 on a Director page) and the post render (1);
 * restored after them.
 */
const DIRECTOR_VIEW_PRIORITY = 0.5;
const DIRECTOR_RESTORE_PRIORITY = 2;
/** Panel clock updates: every few frames, not every frame. */
const UI_EVERY_FRAMES = 6;

type GameCamera = THREE.PerspectiveCamera & { manual?: boolean };

let started = false;
let vehicle: RefObject<VehicleRigidBodyRef | null> = { current: null };
let ready: () => boolean = () => false;

/** The game's root: the scripted one (a Director page is a replay), else the first. */
function gameRoot(): RootStore | null {
  let first: RootStore | null = null;
  for (const { store } of _roots.values()) {
    if (store.getState().frameloop === 'never') return store;
    first ??= store;
  }
  return first;
}

/**
 * Start Director mode on the game's scene. Once per page: a later call (the
 * harness reinstalls on a new segment, the scene remounts) only hands over the
 * current vehicle ref and frame-0 check (`isScriptedReady`).
 */
export function startDirectorStage(vehicleRef: RefObject<VehicleRigidBodyRef | null>, isReady: () => boolean): void {
  vehicle = vehicleRef;
  ready = isReady;
  if (started) return;
  const store = gameRoot();
  if (!store) return;
  started = true;
  const { gl, scene } = store.getState();
  const gameCamera = () => store.getState().camera as GameCamera;

  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 2000);
  const snapshot = createCameraSnapshot();
  const free = createFreeCamera(camera);
  const pose: CameraPose = { position: vec3(), target: vec3(), fov: 70 };
  const flow = { flowSpeed: 1, turbulence: 0 };
  const rigState = createRigState();
  const rigInput: RigInput = {
    tMs: 0,
    dtSec: 1 / DIRECTOR_FPS,
    player: vec3(),
    velocity: vec3(),
    waterY: (x, z) => sampleSweStage(x, z),
  };
  let path: GhostPath | null = null;
  let rigCtx: RigContext = createRigContext(null, []);
  let frames = 0;
  let lending = false;
  let recorder: AudioFrameRecorder | null = null;

  // The rail (and, once the ghost has loaded, its path) drive the rig.
  useDirectorStore.subscribe((s, prev) => {
    if (s.rail !== prev.rail || s.railKey !== prev.railKey) rigCtx = createRigContext(path, s.rail);
    if (s.freeCamera !== prev.freeCamera) free.setEnabled(s.freeCamera, pose);
  });
  // A paused free camera still has to be seen: draw it (no post) when it moves.
  free.onMove(() => {
    const { size } = store.getState();
    camera.aspect = size.width / Math.max(1, size.height);
    camera.updateProjectionMatrix();
    gl.render(scene, camera);
  });

  // The runner is first-person and has no body to see: a stand-in for third-person shots.
  const avatar = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.35, 0.9, 6, 12),
    new THREE.MeshStandardMaterial({ color: '#ff8a3d', emissive: '#5a2205', emissiveIntensity: 0.4, roughness: 0.6 }),
  );
  avatar.castShadow = true;
  avatar.visible = false;
  scene.add(avatar);

  // The panel is DOM, so it cannot render inside the Canvas: a React root of its own.
  const host = document.createElement('div');
  host.className = 'director-root';
  document.body.appendChild(host);
  createRoot(host).render(
    <Suspense fallback={null}>
      <DirectorPanel />
    </Suspense>,
  );

  // The ghost: its path for the cameras, its rail and length for the panel.
  const url = getReplayGhostUrl();
  if (url) {
    void loadReplayPlan(url).then((plan) => {
      if (!plan) {
        useDirectorStore.setState({ phase: 'error', message: 'ghost' });
        return;
      }
      const ghost = decodeGhostFromBase64(plan.file.ghostData);
      path = ghost ? ghostPathFromGhost(ghost) : null;
      bindDirectorGhost(plan.file.ghostData, path?.durationMs ?? plan.file.timeMs);
      rigCtx = createRigContext(path, useDirectorStore.getState().rail);
    });
  }

  gameEvents.on('water-flow-update', (detail) => {
    flow.flowSpeed = detail.flowSpeed ?? 1;
    flow.turbulence = detail.turbulence ?? 0;
  });

  let saved: { width: number; height: number; top: number; left: number; dpr: number; manual: boolean } | null = null;
  registerDirectorStage({
    canvas: gl.domElement,
    isReady: () => ready(),
    framesStepped: () => frames,
    durationMs: () => useDirectorStore.getState().durationMs,
    beginOutput(width, height) {
      const root = store.getState();
      const game = gameCamera();
      saved ??= { ...root.size, dpr: root.viewport.dpr, manual: game.manual === true };
      // The output size must not reshape the gameplay camera: its lens is sim
      // state too, and a replay at another window shape must stay the same run.
      game.manual = true;
      useSessionStore.getState().setRenderScale(1);
      root.setDpr(1);
      root.setSize(width, height);
      document.body.classList.add('director-output');
    },
    endOutput() {
      document.body.classList.remove('director-output');
      if (!saved) return;
      const root = store.getState();
      root.setDpr(saved.dpr);
      root.setSize(saved.width, saved.height, saved.top, saved.left);
      gameCamera().manual = saved.manual;
      saved = null;
    },
    setRecorder(next) {
      recorder = next;
    },
    currentPose: () => pose,
  });

  const subscribe = (priority: number, callback: RenderCallback) =>
    store.getState().internal.subscribe({ current: callback }, priority, store);

  subscribe(DIRECTOR_PRIORITY, () => {
    const frame = frames;
    frames = frame + 1;
    lending = false;
    const body = vehicle.current;
    if (!body) return;
    const t = body.translation();
    const v = body.linvel();
    rigInput.tMs = (frame * 1000) / DIRECTOR_FPS;
    rigInput.player.x = t.x;
    rigInput.player.y = t.y;
    rigInput.player.z = t.z;
    rigInput.velocity.x = v.x;
    rigInput.velocity.y = v.y;
    rigInput.velocity.z = v.z;

    const { settings, freeCamera } = useDirectorStore.getState();
    const shot = freeCamera ? free.pose() : stepRig(settings.mode, rigCtx, rigState, rigInput);
    const game = gameCamera();
    if (shot) {
      // The gameplay camera's far plane and layers (the water surface is a layer of its own).
      camera.near = 0.1;
      camera.far = game.far;
      camera.layers.mask = game.layers.mask;
      camera.position.set(shot.position.x, shot.position.y, shot.position.z);
      camera.lookAt(shot.target.x, shot.target.y, shot.target.z);
      camera.fov = shot.fov;
      camera.updateMatrixWorld();
      pose.position.x = shot.position.x;
      pose.position.y = shot.position.y;
      pose.position.z = shot.position.z;
      pose.target.x = shot.target.x;
      pose.target.y = shot.target.y;
      pose.target.z = shot.target.z;
      pose.fov = shot.fov;
      lending = true;
    } else {
      game.getWorldPosition(camera.position);
      game.getWorldDirection(_forward);
      pose.position.x = camera.position.x;
      pose.position.y = camera.position.y;
      pose.position.z = camera.position.z;
      pose.target.x = pose.position.x + _forward.x * 10;
      pose.target.y = pose.position.y + _forward.y * 10;
      pose.target.z = pose.position.z + _forward.z * 10;
      pose.fov = game.fov;
    }

    avatar.visible = shot !== null;
    avatar.position.set(t.x, t.y + 0.75, t.z);
    if (Math.hypot(v.x, v.z) > 0.5) avatar.rotation.set(0, Math.atan2(-v.x, -v.z), 0);

    recorder?.record({
      playerSpeed: Math.hypot(Number.isFinite(v.x) ? v.x : 0, Number.isFinite(v.z) ? v.z : 0),
      flowSpeed: flow.flowSpeed,
      turbulence: flow.turbulence,
      glacial: isGlacialBiome(useGameStore.getState().currentBiome),
      wetnessMuffle: getActiveSurvivalModifiers()?.sfxWetnessMultiplier ?? 1,
    });

    if (frame % UI_EVERY_FRAMES === 0) useDirectorStore.setState({ frameMs: rigInput.tMs, advanced: true });
  });

  subscribe(DIRECTOR_VIEW_PRIORITY, (state) => {
    if (lending) lendView(gameCamera(), camera, state.size.width / Math.max(1, state.size.height), snapshot);
  });
  subscribe(DIRECTOR_RESTORE_PRIORITY, () => restoreCamera(gameCamera(), snapshot));
}

const _forward = new THREE.Vector3();
