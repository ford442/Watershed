/**
 * ThumbnailRig — the picture a shared river carries, taken from the Workshop's own scene
 * (#658 D): the reach being edited, under the river's sky, without the editor's markers
 * when there is water to show.
 *
 * It lives in the Canvas and hands `captureViewport` to the DOM side. The frame is drawn and
 * copied in one call (systems/photo/captureCanvas.ts, as Photo mode does), so nothing on screen
 * flickers and the canvas needs no `preserveDrawingBuffer`.
 */
import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { shrinkCanvas, webpUnder } from '../../systems/photo/captureCanvas';
import { RIVER_LINK_THUMB_MAX_BYTES, RIVER_THUMB_MAX_BYTES } from '../../systems/map/riverShare';
import type { LevelData } from '../../systems/map/MapSystem.types';
import { segmentFrame } from '../placement/segmentFrame';
import { previewStore } from '../preview/previewStore';
import { workshopStore } from '../workshopStore';
import { EDITOR_ONLY } from '../viewportPrimitives';

const FILE_SIZE = [320, 180] as const;
const LINK_SIZE = [160, 90] as const;
const CROP = FILE_SIZE[0] / FILE_SIZE[1];

export interface RiverPictures {
  /** For a `.wsriver`. */
  file?: string;
  /** For a link: smaller, and under a tighter cap. */
  link?: string;
}

const VIEW_FROM = new THREE.Vector3(0.75, 0.6, 0.5).normalize();
const FOV = 35;
/** Canyon the picture keeps above the centreline (the preview cuts its walls at 7 m over the water). */
const BANK = 5;
const MARGIN = 1.08;

/** The banks of the reach being edited (its segment and its neighbours: what the live preview draws). */
function reachPoints(level: LevelData, focus: number): THREE.Vector3[] {
  const points: THREE.Vector3[] = [];
  for (const index of [focus - 1, focus, focus + 1]) {
    const frame = segmentFrame(level, index);
    if (!frame) continue;
    for (let i = 0; i <= 8; i += 1) {
      const p = frame.path.getPoint(i / 8);
      const half = frame.canyonWidth / 2;
      points.push(new THREE.Vector3(p.x - half, p.y + BANK, p.z), new THREE.Vector3(p.x + half, p.y + BANK, p.z));
    }
  }
  return points;
}

/** A camera with `points` in the middle 16:9 of the picture, looking down along the river. */
function cameraOn(points: readonly THREE.Vector3[], aspect: number): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(FOV, aspect, 0.5, 5000);
  const centre = new THREE.Box3().setFromPoints([...points]).getCenter(new THREE.Vector3());
  camera.position.copy(centre).add(VIEW_FROM);
  camera.lookAt(centre);
  camera.updateMatrixWorld();
  // Back off until every point is inside: each asks for the distance its offset needs.
  const tanV = Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * Math.min(1, aspect / CROP);
  const view = new THREE.Vector3();
  let distance = 10;
  for (const point of points) {
    view.copy(point).applyMatrix4(camera.matrixWorldInverse);
    distance = Math.max(distance, view.z + 1 + MARGIN * Math.max(Math.abs(view.y) / tanV, Math.abs(view.x) / (tanV * CROP)));
  }
  camera.position.copy(centre).addScaledVector(VIEW_FROM, distance);
  camera.updateMatrixWorld();
  return camera;
}

let capture: (() => Promise<RiverPictures>) | null = null;

/** The river's pictures, or nothing when the viewport is not up or the browser cannot encode it. */
export function captureViewport(): Promise<RiverPictures> {
  return capture ? capture().catch(() => ({})) : Promise.resolve({});
}

export function ThumbnailRig() {
  const get = useThree((s) => s.get);
  useEffect(() => {
    const mine = async (): Promise<RiverPictures> => {
      const { level, selectedSegmentIndex } = workshopStore.getState();
      const points = level ? reachPoints(level, selectedSegmentIndex) : [];
      if (!level || points.length === 0) return {};
      const { gl, scene } = get();
      const hidden: THREE.Object3D[] = [];
      if ((previewStore.getState().readout?.revision ?? 0) > 0) {
        scene.traverse((o) => {
          if (o.visible && o.userData[EDITOR_ONLY]) hidden.push(o);
        });
      }
      const sky = level.world.biome.sky?.color ?? '#87ceeb';
      const { background } = scene;
      let copy: HTMLCanvasElement | null;
      for (const o of hidden) o.visible = false;
      scene.background = new THREE.Color(sky);
      try {
        gl.render(scene, cameraOn(points, gl.domElement.width / Math.max(1, gl.domElement.height)));
        copy = shrinkCanvas(gl.domElement, ...FILE_SIZE, sky);
      } finally {
        scene.background = background;
        for (const o of hidden) o.visible = true;
      }
      const small = copy && shrinkCanvas(copy, ...LINK_SIZE, sky);
      if (!copy || !small) return {};
      const [file, link] = await Promise.all([webpUnder(copy, RIVER_THUMB_MAX_BYTES), webpUnder(small, RIVER_LINK_THUMB_MAX_BYTES)]);
      return { ...(file ? { file } : {}), ...(link ? { link } : {}) };
    };
    capture = mine;
    return () => {
      if (capture === mine) capture = null;
    };
  }, [get]);
  return null;
}
