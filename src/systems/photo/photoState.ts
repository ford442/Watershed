/**
 * photoState.ts — Photo mode's settings, input accumulators and capture request (E.1).
 *
 * A small vanilla store for what the panel edits (FOV, exposure, depth of field, hour) and
 * the stage reads; `photoLook` mirrors the post-chain half of it. The per-frame input the
 * stage consumes (drag deltas, touch move buttons) lives in `photoInput`, a plain record, so
 * a drag does not churn React.
 */
import { create } from 'zustand';
import { NEUTRAL_LOOK, photoLook, resetPhotoLook } from './photoLook';
import { setPhotoOpen } from './photoOpen';
import { restoreSky, scrubSky } from './photoSky';

export const PHOTO_FOV_MIN = 30;
export const PHOTO_FOV_MAX = 110;
export const PHOTO_EV_MAX = 3;
export const PHOTO_FOCUS_MIN = 1;
export const PHOTO_FOCUS_MAX = 200;

export type PhotoScale = 1 | 2;

export interface PhotoShot {
  id: number;
  ok: boolean;
  name: string;
  width: number;
  height: number;
}

export interface PhotoState {
  open: boolean;
  fov: number;
  exposureEv: number;
  dofOn: boolean;
  dofFocusM: number;
  dofAmount: number;
  /** Game hour the sky is scrubbed to; null = the run's own. */
  hour: number | null;
  /** A capture the stage has not taken yet. */
  request: { id: number; scale: PhotoScale } | null;
  lastShot: PhotoShot | null;
  begin(fov: number): void;
  end(): void;
  setFov(v: number): void;
  setExposureEv(v: number): void;
  setDofOn(v: boolean): void;
  setDofFocusM(v: number): void;
  setDofAmount(v: number): void;
  setHour(v: number): void;
  capture(scale: PhotoScale): void;
  finishShot(shot: Omit<PhotoShot, 'id'>): void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));

// run-state: session — the photo UI belongs to the page, not a run
let nextId = 1;

// run-state: session — the photo UI belongs to the page, not a run
export const usePhotoStore = create<PhotoState>((set, get) => ({
  open: false,
  fov: 70,
  exposureEv: NEUTRAL_LOOK.exposureEv,
  dofOn: NEUTRAL_LOOK.dofOn,
  dofFocusM: NEUTRAL_LOOK.dofFocusM,
  dofAmount: NEUTRAL_LOOK.dofAmount,
  hour: null,
  request: null,
  lastShot: null,
  begin: (fov) => {
    resetPhotoLook();
    setPhotoOpen(true);
    set({
      open: true,
      fov: clamp(fov, PHOTO_FOV_MIN, PHOTO_FOV_MAX),
      exposureEv: NEUTRAL_LOOK.exposureEv,
      dofOn: NEUTRAL_LOOK.dofOn,
      dofFocusM: NEUTRAL_LOOK.dofFocusM,
      dofAmount: NEUTRAL_LOOK.dofAmount,
      hour: null,
      request: null,
      lastShot: null,
    });
  },
  end: () => {
    restoreSky();
    resetPhotoLook();
    setPhotoOpen(false);
    set({ open: false, hour: null, request: null });
  },
  setFov: (v) => set({ fov: clamp(v, PHOTO_FOV_MIN, PHOTO_FOV_MAX) }),
  setExposureEv: (v) => {
    const ev = clamp(v, -PHOTO_EV_MAX, PHOTO_EV_MAX);
    photoLook.exposureEv = ev;
    set({ exposureEv: ev });
  },
  setDofOn: (v) => {
    photoLook.dofOn = v;
    set({ dofOn: v });
  },
  setDofFocusM: (v) => {
    const m = clamp(v, PHOTO_FOCUS_MIN, PHOTO_FOCUS_MAX);
    photoLook.dofFocusM = m;
    set({ dofFocusM: m });
  },
  setDofAmount: (v) => {
    const a = clamp(v, 0, 1);
    photoLook.dofAmount = a;
    set({ dofAmount: a });
  },
  setHour: (v) => {
    const h = clamp(v, 0, 24);
    scrubSky(h);
    set({ hour: h });
  },
  capture: (scale) => {
    if (!get().open || get().request) return;
    set({ request: { id: nextId++, scale } });
  },
  finishShot: (shot) => set({ request: null, lastShot: { ...shot, id: nextId++ } }),
}));

/** What the stage consumes each frame (written by the panel and the pointer surface). */
export interface PhotoInput {
  /** Touch / on-screen move buttons: −1…1 per axis. */
  right: number;
  forward: number;
  up: number;
  /** Pointer drag, pixels since the stage last read it. */
  dragDx: number;
  dragDy: number;
  /** Wheel / pinch: metres to dolly forward since the last read. */
  dolly: number;
}

// run-state: session — per-frame input of the page's photo mode
export const photoInput: PhotoInput = { right: 0, forward: 0, up: 0, dragDx: 0, dragDy: 0, dolly: 0 };

export function clearPhotoInput(): void {
  photoInput.right = 0;
  photoInput.forward = 0;
  photoInput.up = 0;
  photoInput.dragDx = 0;
  photoInput.dragDy = 0;
  photoInput.dolly = 0;
}
